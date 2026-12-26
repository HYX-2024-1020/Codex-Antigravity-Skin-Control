using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace ChatGptSkinStudio;

internal static class MediaCompatibility
{
    private static readonly SemaphoreSlim Converting = new(1, 1);

    internal static async Task<OfflineMedia> PrepareAsync(OfflineMedia source, CancellationToken token, bool force = false)
    {
        if (source.Kind is not ("video" or "image")) return source;
        string extension = Path.GetExtension(source.Path).ToLowerInvariant();
        bool video = source.Kind == "video";
        var input = new FileInfo(source.Path);
        if (!input.Exists) throw new FileNotFoundException("原素材已移动，请重新扫描。");
        string key = Library.Hash($"media-v1|{input.FullName}|{input.Length}|{input.LastWriteTimeUtc.Ticks}");
        string directory = Path.Combine(LocalStore.Root, "compatible");
        string output = Path.Combine(directory, key + (video ? ".mp4" : ".png"));
        OfflineMedia converted = new(source.Kind, output, video ? "兼容视频 · H.264 静音副本" : "兼容图片 · PNG", source.SourceEntry);
        if (File.Exists(output)) return converted;
        if (!force)
        {
            if (!video && extension is not (".webp" or ".avif" or ".tif" or ".tiff")) return source;
            if (video && (extension is ".mp4" or ".m4v") && !await NeedsConversionAsync(input.FullName, token)) return source;
        }
        string? tool = FindFFmpeg();
        if (tool == null)
        {
            if (!force) return source;
            throw new InvalidOperationException("系统解码失败。请安装 FFmpeg 并加入 PATH，或将 ffmpeg.exe 放入 " + Path.Combine(LocalStore.Root, "tools"));
        }
        await Converting.WaitAsync(token);
        string temporary = Path.Combine(directory, Guid.NewGuid().ToString("N") + Path.GetExtension(output));
        try
        {
            if (File.Exists(output)) return converted;
            Directory.CreateDirectory(directory);
            var start = new ProcessStartInfo(tool) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true };
            foreach (string argument in new[] { "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i", input.FullName, "-map", "0:v:0", "-an", "-sn", "-dn" })
                start.ArgumentList.Add(argument);
            if (video)
            {
                foreach (string argument in new[] { "-vf", "scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1", "-fpsmax", "60", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "18", "-movflags", "+faststart" })
                    start.ArgumentList.Add(argument);
            }
            else { start.ArgumentList.Add("-frames:v"); start.ArgumentList.Add("1"); }
            start.ArgumentList.Add(temporary);
            using var process = Process.Start(start) ?? throw new InvalidOperationException("无法启动 FFmpeg。");
            using var job = new OwnedJob();
            job.Assign(process.Handle);
            var errors = process.StandardError.ReadToEndAsync();
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromMinutes(15));
            try { await process.WaitForExitAsync(timeout.Token); }
            catch (OperationCanceledException)
            {
                if (!process.HasExited) process.Kill(true);
                await process.WaitForExitAsync();
                token.ThrowIfCancellationRequested();
                throw new TimeoutException("视频转换超时，请尝试较短的素材。");
            }
            if (process.ExitCode != 0 || !File.Exists(temporary) || new FileInfo(temporary).Length == 0)
            {
                LocalStore.Log("ffmpeg", await errors);
                throw new InvalidOperationException("FFmpeg 无法转换此素材，请检查文件完整性、磁盘空间及编码支持。");
            }
            token.ThrowIfCancellationRequested();
            try { File.Move(temporary, output); }
            catch (IOException) when (File.Exists(output)) { }
            return converted;
        }
        finally
        {
            Converting.Release();
            File.Delete(temporary);
        }
    }

    private static string? FindFFmpeg()
    {
        string[] folders = { Path.Combine(LocalStore.Root, "tools"), AppContext.BaseDirectory };
        return folders.Concat((Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator))
            .Where(Path.IsPathFullyQualified).Select(folder => Path.Combine(folder, "ffmpeg.exe")).FirstOrDefault(File.Exists);
    }

    private static async Task<bool> NeedsConversionAsync(string path, CancellationToken token)
    {
        // The MP4 sample entry can live in a moov atom at either end of the file.
        using var stream = File.OpenRead(path);
        byte[] buffer = new byte[Math.Min(stream.Length, 1024 * 1024)];
        foreach (long position in new[] { 0L, stream.Length - buffer.Length }.Distinct())
        {
            stream.Position = position;
            await stream.ReadExactlyAsync(buffer, token);
            if (buffer.AsSpan().IndexOf("hvc1"u8) >= 0 || buffer.AsSpan().IndexOf("hev1"u8) >= 0 ||
                buffer.AsSpan().IndexOf("av01"u8) >= 0 || buffer.AsSpan().IndexOf("vp09"u8) >= 0) return true;
        }
        return false;
    }
}

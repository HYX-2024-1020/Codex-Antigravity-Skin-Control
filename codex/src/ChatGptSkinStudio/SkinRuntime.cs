using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace ChatGptSkinStudio;

internal sealed record SkinCommand(string Action, SkinAsset? Asset = null, Preferences? Appearance = null);
internal sealed record SkinStatus(string Title = "", string Material = "", NativeState? Frame = null, bool Paused = false, string Error = "");

internal sealed class SkinRuntime
{
    private const string Instance = @"Local\ChatGptSkinStudio-Runtime-1";
    private const string Shutdown = @"Local\ChatGptSkinStudio-RuntimeStop-1";
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private static readonly string PipeName = "ChatGptSkinStudio-Runtime-1-" + GetSessionId();
    private static string Executable => Path.Combine(AppContext.BaseDirectory, "ChatGptSkinStudio.exe");
    private static string StartupCommand => $"\"{Executable}\" --skin-runtime";

    private RenderLease? active, intro;
    private (SkinAsset Asset, Preferences Settings)? sceneRetry;
    private string generation = "", attempted = "", title = "";
    private bool paused, observed;

    private static int GetSessionId()
    {
        using var process = Process.GetCurrentProcess();
        return process.SessionId;
    }

    internal static bool LoginEnabled()
    {
        using var key = Registry.CurrentUser.OpenSubKey(RunKey);
        return key?.GetValue("ChatGptSkinStudio") is string value &&
            value.StartsWith($"\"{Executable}\" ", StringComparison.OrdinalIgnoreCase);
    }

    internal static void SetLogin(bool enabled)
    {
        using var key = Registry.CurrentUser.CreateSubKey(RunKey);
        if (enabled) key.SetValue("ChatGptSkinStudio", StartupCommand);
        else if (LoginEnabled()) key.DeleteValue("ChatGptSkinStudio", false);
    }

    internal static void Start()
    {
        if (Mutex.TryOpenExisting(Instance, out var running))
        {
            running.Dispose();
            return;
        }
        using var process = Process.Start(new ProcessStartInfo(Executable, "--skin-runtime")
        {
            UseShellExecute = false, CreateNoWindow = true
        }) ?? throw new InvalidOperationException("皮肤后台未能启动。");
    }

    internal static void RequestShutdown()
    {
        try { using var signal = EventWaitHandle.OpenExisting(Shutdown); signal.Set(); }
        catch (WaitHandleCannotBeOpenedException) { }
    }

    internal static async Task<SkinStatus> SendAsync(SkinCommand command, CancellationToken token)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(command.Action == "status" ? 1 : 960));
        await using var pipe = new NamedPipeClientStream(".", PipeName, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        await pipe.ConnectAsync(timeout.Token);
        using var reader = new StreamReader(pipe, Encoding.UTF8, leaveOpen: true);
        await WriteLineAsync(pipe, JsonSerializer.Serialize(command), timeout.Token);
        string? response = await reader.ReadLineAsync(timeout.Token);
        var status = response is null ? null : JsonSerializer.Deserialize<SkinStatus>(response);
        if (status is null) throw new IOException("皮肤后台未返回状态。");
        if (status.Error.Length > 0) throw new InvalidOperationException(status.Error);
        return status;
    }

    internal static async Task<int> RunAsync()
    {
        using var instance = new Mutex(false, Instance, out bool first);
        if (!first) return 0;
        using var stop = new EventWaitHandle(false, EventResetMode.ManualReset, Shutdown);
        using var cancellation = new CancellationTokenSource();
        var registration = ThreadPool.RegisterWaitForSingleObject(stop, (_, _) => cancellation.Cancel(), null, Timeout.Infinite, true);
        var runtime = new SkinRuntime();
        try { await runtime.ListenAsync(cancellation.Token); }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
        finally
        {
            registration.Unregister(null);
            await runtime.ClearAsync();
        }
        return 0;
    }

    private async Task ListenAsync(CancellationToken token)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(500));
        Task<bool> tick = timer.WaitForNextTickAsync(token).AsTask();
        while (true)
        {
            await using var pipe = new NamedPipeServerStream(PipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            Task connect = pipe.WaitForConnectionAsync(token);
            while (await Task.WhenAny(connect, tick) == tick)
            {
                await tick;
                try { await ObserveAsync(token); }
                catch (Exception ex) when (!token.IsCancellationRequested) { LocalStore.Log("skin-runtime", ex.Message); }
                tick = timer.WaitForNextTickAsync(token).AsTask();
            }
            await connect;
            try
            {
                using var reader = new StreamReader(pipe, Encoding.UTF8, leaveOpen: true);
                using var requestTimeout = CancellationTokenSource.CreateLinkedTokenSource(token);
                requestTimeout.CancelAfter(TimeSpan.FromSeconds(2));
                string? line = await reader.ReadLineAsync(requestTimeout.Token);
                if (line is null) continue;
                SkinStatus reply;
                try { reply = await ExecuteAsync(JsonSerializer.Deserialize<SkinCommand>(line), token); }
                catch (Exception ex) when (!token.IsCancellationRequested)
                {
                    LocalStore.Log("skin-command", ex.Message);
                    reply = new SkinStatus(Error: ex.Message);
                }
                await WriteLineAsync(pipe, JsonSerializer.Serialize(reply), token);
            }
            catch (IOException) { }
            catch (OperationCanceledException) when (!token.IsCancellationRequested) { }
        }
    }

    private static ValueTask WriteLineAsync(Stream stream, string line, CancellationToken token) =>
        stream.WriteAsync(Encoding.UTF8.GetBytes(line + "\n").AsMemory(), token);

    private async Task<SkinStatus> ExecuteAsync(SkinCommand? command, CancellationToken token)
    {
        switch (command?.Action)
        {
            case "status":
                break;
            case "apply" when command.Asset is { } asset && command.Appearance is { } appearance:
                var client = DesktopClient.Find() ?? throw new InvalidOperationException("请先打开 Codex 桌面端。");
                client = await DesktopClient.RestoreForApplyAsync(client, token);
                await ApplyAsync(asset, appearance, client, false, token);
                break;
            case "pause":
                paused = true;
                await ClearAsync();
                break;
            case "stop":
                // Suppress another automatic apply while the manager saves the disabled setting.
                attempted = generation = DesktopClient.Find()?.Generation ?? "";
                paused = false;
                title = "";
                await ClearAsync();
                break;
            default:
                throw new InvalidOperationException("无法识别皮肤命令。");
        }
        return new SkinStatus(title, active?.Material?.Description ?? "", active?.Session.ReadState(), paused);
    }

    private async Task ObserveAsync(CancellationToken token)
    {
        var client = DesktopClient.Find();
        string current = client?.Generation ?? "";
        if (current != generation || Ended(active))
        {
            var ended = active;
            // A lost source HWND ends capture even though both the client and engine
            // are still alive. Retry once, never on pause, shutdown or decoder errors.
            var retry = current == generation && client is { Minimized: false } &&
                ended?.Session.ReadState()?.Error == "window_changed" ? sceneRetry : null;
            sceneRetry = null;
            active = null;
            if (ended is not null) await ended.DisposeAsync();
            if (retry is { } scene)
                await ApplyAsync(scene.Asset, scene.Settings, client!, false, token, recovering: true);
        }
        if (intro is not null && (current != generation || Ended(intro)))
        {
            await intro.DisposeAsync();
            intro = null;
        }
        bool animate = observed;
        observed = true;
        if (current != generation)
        {
            generation = current;
            attempted = "";
        }
        if (client is null || client.Minimized || paused || current == attempted) return;
        attempted = current;
        var settings = LocalStore.Load();
        if (settings.AutoApply && settings.ResumeOnClient)
        {
            var asset = (await Task.Run(() => Library.Scan(settings, token), token)).Items.FirstOrDefault(item => item.Id == settings.AppliedId);
            if (asset is not null) await ApplyAsync(asset, settings, client, animate, token);
        }
        else if (animate && settings.IntroEnabled)
            intro = await RenderLease.StartAsync(Library.Builtins()[0], settings, client, "render", nint.Zero, true, token, true);
    }

    private static bool Ended(RenderLease? lease) =>
        lease is not null && (!lease.Session.Alive || lease.Session.ReadState()?.State is "error" or "stopped");

    private async Task ApplyAsync(SkinAsset asset, Preferences settings, ClientWindow client, bool animate, CancellationToken token, bool recovering = false)
    {
        var pending = await RenderLease.StartAsync(asset, settings, client, "render", nint.Zero, animate, token);
        var old = active;
        var opening = intro;
        active = pending;
        sceneRetry = asset.LiveScene && !recovering ? (asset, settings) : null;
        intro = null;
        generation = attempted = client.Generation;
        title = asset.Title;
        paused = false;
        if (old is not null) await old.DisposeAsync();
        if (opening is not null) await opening.DisposeAsync();
    }

    private async Task ClearAsync()
    {
        var old = active;
        var opening = intro;
        active = intro = null;
        sceneRetry = null;
        if (old is not null) await old.DisposeAsync();
        if (opening is not null) await opening.DisposeAsync();
    }
}

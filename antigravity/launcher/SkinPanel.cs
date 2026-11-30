using System;
using System.IO;
using System.Net;
using System.Diagnostics;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using System.Collections.Generic;

class SkinPanel {
    const string Title = "Antigravity 皮肤控制台";
    static string PanelUrl() {
        string info = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            @".gemini\config\wallpaper-engine-control\sidecar-info.json");
        try {
            var fields = new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(info));
            int port = Convert.ToInt32(fields["port"]);
            if (port < 1 || port > 65535) return null;
            string url = "http://127.0.0.1:" + port + "/";
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Proxy = null;
            req.Timeout = 1000;
            req.ReadWriteTimeout = 1000;
            req.AllowAutoRedirect = false;
            using (var response = req.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream())) {
                return reader.ReadToEnd().Contains("workshop-open") ? url : null;
            }
        } catch (Exception) { return null; }
    }
    [STAThread] static void Main() {
        try {
            string url = PanelUrl();
            if (url == null) {
                string shortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Antigravity.lnk");
                if (File.Exists(shortcut) && MessageBox.Show("皮肤服务尚未就绪。现在打开 Antigravity 并连接吗？",Title,MessageBoxButtons.YesNo) == DialogResult.Yes) {
                    Process.Start(shortcut);
                    for(int attempt = 0; attempt < 40 && url == null; attempt++) {
                        Thread.Sleep(500);
                        url = PanelUrl();
                    }
                }
                if (url == null) {
                    MessageBox.Show("请在 Antigravity 中确认主题控制中心已启用，然后重新打开本工具。",Title);
                    return;
                }
            }
            url += "?desktop";
            string edge = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe");
            if (File.Exists(edge)) Process.Start(edge, "--app=" + url);
            else Process.Start(url);
        } catch (Exception e) { MessageBox.Show(e.Message, Title); }
    }
}

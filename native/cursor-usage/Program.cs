using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;
using System.Text.Json;

sealed class ReaderWindow(bool login) : Form { protected override bool ShowWithoutActivation => !login; }
static class Program {
    [STAThread]
    static void Main(string[] args) {
        ApplicationConfiguration.Initialize();
        bool login=args.Contains("--login");
        var root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"RelayDeck","CursorUsage");
        Directory.CreateDirectory(root);
        var file=Path.Combine(root,"limits.json");
        using var gate=new Mutex(true,@"Local\RelayDeckCursorReader",out bool owner);
        if (!owner) return;
        using var window=new ReaderWindow(login) { Text="Cursor usage - RelayDeck",Width=1024,Height=800,ShowInTaskbar=login,Opacity=login?1:0 };
        var view=new WebView2 {Dock=DockStyle.Fill};
        window.Controls.Add(view);
        var timer=new System.Windows.Forms.Timer {Interval=login?600000:18000};
        timer.Tick+=(_,_)=>Finish();
        void Finish(){
            if(login)window.Close();
            else Application.ExitThread();
        }
        async void StartReader(){
            timer.Start();
            try {
                var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(root,"Profile"));
                await view.EnsureCoreWebView2Async(env);
                var web=view.CoreWebView2;
                web.Settings.AreHostObjectsAllowed=false;
                web.Settings.IsWebMessageEnabled=false;
                web.PermissionRequested+=(_,e)=>e.State=CoreWebView2PermissionState.Deny;
                web.NewWindowRequested+=(_,e)=>{e.Handled=true;if(login && Uri.TryCreate(e.Uri,UriKind.Absolute,out var u)&&u.Scheme=="https")web.Navigate(e.Uri);};
                const string summary="https://cursor.com/api/usage-summary";

                bool reading=false;
                async Task ReadSummary(){
                    if(reading || !Uri.TryCreate(web.Source,UriKind.Absolute,out var u) ||
                       u.GetLeftPart(UriPartial.Authority)!="https://cursor.com")return;
                    reading=true;
                    try {
                        if(u.AbsolutePath!="/api/usage-summary"){
                            if(!login)return;
                            if(!u.AbsolutePath.StartsWith("/dashboard")&&!u.AbsolutePath.StartsWith("/settings"))return;
                            await web.ExecuteScriptAsync("void fetch('/api/usage-summary',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(d=>{if(d)window.__relayUsage={plan:d.individualUsage?.plan,reset:d.billingCycleEnd}}).catch(()=>{})");
                            return;
                        }
                        var json=await web.ExecuteScriptAsync("(()=>{const d=JSON.parse(document.querySelector('pre')?.textContent||document.body.innerText);return {plan:d.individualUsage?.plan,reset:d.billingCycleEnd}})()");
                        Save(json);
                    } catch { } finally {reading=false;if(!login)Finish();}
                }
                void Save(string json){
                    using var doc=JsonDocument.Parse(json);
                    var data=doc.RootElement;
                    var plan=data.GetProperty("plan");
                    var reset=data.GetProperty("reset").GetDateTimeOffset();
                    var values=new Dictionary<string,double>();
                    foreach(var key in new[]{"totalPercentUsed","autoPercentUsed","apiPercentUsed"})
                        if(plan.TryGetProperty(key,out var v)&&v.ValueKind==JsonValueKind.Number)values[key]=v.GetDouble();
                    if(values.Count==0||reset<=DateTimeOffset.UtcNow)return;
                    File.WriteAllText(file+".tmp",JsonSerializer.Serialize(new {values,reset,checkedAt=DateTimeOffset.UtcNow}));
                    File.Move(file+".tmp",file,true);
                    if(login)Finish();
                }
                web.NavigationCompleted+=async (_,e)=>{if(e.IsSuccess)await ReadSummary();};
                var poll=new System.Windows.Forms.Timer {Interval=1500};
                if(login){
                    poll.Tick+=async (_,_)=>{
                        if(!web.Source.StartsWith("https://cursor.com/"))return;
                        try{var data=await web.ExecuteScriptAsync("window.__relayUsage||null");if(data!="null")Save(data);}catch{}
                    };
                    window.FormClosed+=(_,_)=>poll.Dispose();
                    poll.Start();
                }
                web.Navigate(login?"https://cursor.com/dashboard":summary);
            } catch {Finish();}
        }
        if(login){
            window.Shown+=(_,_)=>StartReader();
            Application.Run(window);
        }else{
            // Initialize the control on a hidden handle. Never show or activate the form.
            _=window.Handle;
            _=view.Handle;
            window.BeginInvoke((Action)StartReader);
            Application.Run();
        }
    }
}

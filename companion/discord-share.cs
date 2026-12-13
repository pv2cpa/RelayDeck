using System;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

internal static class DiscordShare
{
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr window, int command);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);

    private static Condition ButtonNamed(string name)
    {
        return new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
            new OrCondition(
                new PropertyCondition(AutomationElement.NameProperty, name, PropertyConditionFlags.IgnoreCase),
                new PropertyCondition(AutomationElement.HelpTextProperty, name, PropertyConditionFlags.IgnoreCase)),
            new PropertyCondition(AutomationElement.IsEnabledProperty, true),
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
    }

    private static bool TryInvoke(AutomationElement button)
    {
        object pattern;
        if (button == null || !button.TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
            return false;

        ((InvokePattern)pattern).Invoke();
        return true;
    }

    [STAThread]
    private static int Main()
    {
        var windows = Process.GetProcessesByName("Discord")
            .Where(process => process.SessionId == Process.GetCurrentProcess().SessionId)
            .Select(process => process.MainWindowHandle)
            .Where(candidate => candidate != IntPtr.Zero)
            .Distinct()
            .ToArray();
        if (windows.Length == 0) return 3;

        var shareButton = new OrCondition(ButtonNamed("Share Your Screen"), ButtonNamed("Share Screen"));
        var stopButton = new OrCondition(
            ButtonNamed("Stop Streaming"), ButtonNamed("Stop Sharing"),
            ButtonNamed("Stop Screen Share"), ButtonNamed("Stop Screen Sharing"));
        foreach (var handle in windows)
        {
            if (IsIconic(handle)) ShowWindowAsync(handle, 9); // SW_RESTORE
            SetForegroundWindow(handle);

            for (var attempt = 0; attempt < 4; attempt++)
            {
                try
                {
                    var window = AutomationElement.FromHandle(handle);
                    var stopControls = window.FindAll(TreeScope.Descendants, stopButton);
                    if (stopControls.Count > 0)
                    {
                        foreach (AutomationElement stop in stopControls)
                            if (TryInvoke(stop)) return 4;
                        return 5;
                    }

                    if (TryInvoke(window.FindFirst(TreeScope.Descendants, shareButton))) return 0;
                }
                catch (ElementNotAvailableException)
                {
                    // The Discord window can re-create its controls when restored.
                }

                Thread.Sleep(200);
            }
        }

        return 2;
    }
}

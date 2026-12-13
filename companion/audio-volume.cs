using System;
using System.Runtime.InteropServices;

public static class AudioVolume
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int flow, uint state, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, uint context, IntPtr parameters,
            [MarshalAs(UnmanagedType.IUnknown)] out object instance);
    }

    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolume
    {
        [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int GetChannelCount(out uint count);
        [PreserveSig] int SetMasterVolumeLevel(float decibels, ref Guid context);
        [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid context);
        [PreserveSig] int GetMasterVolumeLevel(out float decibels);
        [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
        [PreserveSig] int SetChannelVolumeLevel(uint channel, float decibels, ref Guid context);
        [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
        [PreserveSig] int GetChannelVolumeLevel(uint channel, out float decibels);
        [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
        [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool muted, ref Guid context);
        [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool muted);
    }

    public sealed class Status
    {
        public int Level { get; private set; }
        public bool Muted { get; private set; }

        public Status(float level, bool muted)
        {
            Level = (int)Math.Round(level * 100);
            Muted = muted;
        }
    }

    public static Status Adjust(int percentagePoints)
    {
        var enumerator = (IMMDeviceEnumerator)(object)new MMDeviceEnumerator();
        IMMDevice device = null;
        object instance = null;
        try
        {
            const int render = 0;
            const int multimedia = 1;
            const uint inProcessServer = 1;
            Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(render, multimedia, out device));
            Guid iid = typeof(IAudioEndpointVolume).GUID;
            Marshal.ThrowExceptionForHR(device.Activate(ref iid, inProcessServer, IntPtr.Zero, out instance));
            var endpoint = (IAudioEndpointVolume)instance;
            float level;
            Marshal.ThrowExceptionForHR(endpoint.GetMasterVolumeLevelScalar(out level));
            if (percentagePoints != 0)
            {
                float target = Math.Max(0f, Math.Min(1f, level + percentagePoints / 100f));
                if (target != level)
                {
                    Guid context = Guid.Empty;
                    Marshal.ThrowExceptionForHR(endpoint.SetMasterVolumeLevelScalar(target, ref context));
                    Marshal.ThrowExceptionForHR(endpoint.GetMasterVolumeLevelScalar(out level));
                }
            }
            bool muted;
            Marshal.ThrowExceptionForHR(endpoint.GetMute(out muted));
            return new Status(level, muted);
        }
        finally
        {
            if (instance != null) Marshal.ReleaseComObject(instance);
            if (device != null) Marshal.ReleaseComObject(device);
            Marshal.ReleaseComObject(enumerator);
        }
    }
}

// Windows PowerShell 5.1 Add-Type. Change only this interactive test desktop,
// without writing to the registry. Keep the original mode for finally.
using System;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Collections.Generic;
using System.Diagnostics;

public sealed class LabDesktop : IDisposable {
    [StructLayout(LayoutKind.Explicit, Size=220)]
    struct DevModeW {
        [FieldOffset(68)] public ushort size;
        [FieldOffset(72)] public uint fields;
        [FieldOffset(172)] public uint width;
        [FieldOffset(176)] public uint height;
    }
    [DllImport("user32.dll")] static extern bool EnumDisplaySettingsW(IntPtr device, int mode, ref DevModeW output);
    [DllImport("user32.dll")] static extern int ChangeDisplaySettingsW(ref DevModeW mode, uint flags);
    [DllImport("user32.dll")] static extern uint GetDpiForSystem();
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    static DevModeW Read() {
        DevModeW d = new DevModeW { size = 220 };
        if (!EnumDisplaySettingsW(IntPtr.Zero, -1, ref d)) throw new Exception("No current display mode");
        return d;
    }
    DevModeW initial = Read();
    bool changed;
    public string Original { get { return initial.width + "x" + initial.height; } }
    public string Current { get { DevModeW d = Read(); return d.width + "x" + d.height; } }
    public uint Dpi {
        get {
            IntPtr old = SetThreadDpiAwarenessContext(new IntPtr(-4));
            try { return GetDpiForSystem(); }
            finally { if (old != IntPtr.Zero) SetThreadDpiAwarenessContext(old); }
        }
    }
    public void Prepare() {
        if (Current == "1920x1080") return;
        DevModeW d = initial;
        d.width = 1920;
        d.height = 1080;
        d.fields = 0x180000; // DM_PELSWIDTH | DM_PELSHEIGHT
        if (ChangeDisplaySettingsW(ref d, 2) != 0 || ChangeDisplaySettingsW(ref d, 0) != 0)
            throw new Exception("Set DCV Display to 1920x1080 then retry");
        changed = true;
        System.Threading.Thread.Sleep(800);
        if (Current != "1920x1080") throw new Exception("DCV overrode the requested desktop");
    }
    public void Dispose() {
        if (changed && ChangeDisplaySettingsW(ref initial, 0) != 0)
            throw new Exception("Failed to restore display mode");
        changed = false;
    }
}

// Sampling may stall the compositor. Only use in a separate, untimed job.
public sealed class LabCapture {
    [StructLayout(LayoutKind.Sequential)] struct ClientRect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Origin { public int x,y; }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out ClientRect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref Origin origin);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    public sealed class Phase {
        public int count, black, white, late;
        public long filledMs = -1;
    }
    public List<Phase> Samples = new List<Phase>();
    bool zoomed;
    long next, begin;
    public void Sample(int player, long time, string dir) {
        IntPtr h = GetForegroundWindow();
        uint pid;
        if (GetWindowThreadProcessId(h,out pid) == 0 || pid != player) return;
        if (!IsZoomed(h)) { zoomed=false; return; }
        if (!zoomed) { Samples.Add(new Phase()); next=begin=time; zoomed=true; }
        if (time < next) return;
        IntPtr old = SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (old == IntPtr.Zero) throw new Exception("Cannot get physical client pixels");
        try {
            ClientRect r;
            Origin pt=new Origin();
            if (!GetClientRect(h,out r) || !ClientToScreen(h,ref pt)) return;
            int w=r.right, b=r.bottom;
            if (w!=1920 || b<940 || b>1030) return;
            using (Bitmap src=new Bitmap(w,b,PixelFormat.Format24bppRgb)) {
                using (Graphics g=Graphics.FromImage(src))
                    g.CopyFromScreen(pt.x,pt.y,0,0,new Size(w,b),CopyPixelOperation.SourceCopy);
                if (h!=GetForegroundWindow() || !IsZoomed(h)) return;
                using (Bitmap dst=new Bitmap(src,w/3,b/3)) {
                    Phase phase=Samples[Samples.Count-1];
                    long dt=time-begin;
                    dst.Save(Path.Combine(dir,string.Format("client-{0}-{1:D6}.jpg",Samples.Count,dt)),ImageFormat.Jpeg);
                    int black=0, white=0, n=0;
                    for(int y=100;y<dst.Height-20;y+=8) for(int x=38;x<605;x+=8) {
                        Color c=dst.GetPixel(x,y);
                        if (c.R<12 && c.G<12 && c.B<12) black++;
                        if (c.R>240 && c.G>240 && c.B>240) white++;
                        n++;
                    }
                    phase.count++;
                    if (black>n*.20) phase.black++;
                    if (white>n*.20) phase.white++;
                    if (black>n*.20 || white>n*.20) {
                        if(dt>=350) phase.late++;
                    } else if (phase.filledMs<0) phase.filledMs=dt;
                    next=time+(dt<320 ? 34 : 280);
                }
            }
        } finally { SetThreadDpiAwarenessContext(old); }
    }
}

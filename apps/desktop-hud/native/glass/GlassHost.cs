using System.Numerics;
using System.Runtime.InteropServices;
using Windows.UI.Composition;
using Windows.UI.Composition.Desktop;
using Windows.System;
using WinRT;

namespace Gematron.NativeGlass;

/// <summary>Native DWM backdrop, geometrically clipped inside the Electron HWND.
/// All methods run on the Electron UI thread. Never captures desktop pixels.</summary>
public static class GlassHost
{
    [StructLayout(LayoutKind.Sequential)] private struct QueueOptions { public int Size, Thread, Apartment; }
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("coremessaging.dll")] private static extern int CreateDispatcherQueueController(QueueOptions options, out IntPtr controller);
    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int CreateTarget(IntPtr self, IntPtr hwnd, int topmost, out IntPtr result);

    private const int UseHostBackdropBrush = 17;
    private static readonly Guid DesktopInterop = new("29E691FA-4567-4DCA-B319-D0F207EB6807");
    private static IntPtr queue;
    private static Compositor? compositor;
    private static DesktopWindowTarget? target;
    private static SpriteVisual? visual;
    private static CompositionRoundedRectangleGeometry? geometry;
    private static CompositionGeometricClip? clip;
    private static CompositionBackdropBrush? brush;
    private static IntPtr activeWindow;
    private static uint ownerThread;
    private static int previousWidth, previousHeight, previousRadius;
    private static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }
    private static bool OwnWindow(IntPtr hwnd) => hwnd != IntPtr.Zero && GetWindowThreadProcessId(hwnd, out uint pid) != 0 && pid == (uint)Environment.ProcessId;
    private static void CheckThread()
    {
        uint thread = GetCurrentThreadId();
        if (ownerThread == 0) ownerThread = thread;
        if (thread != ownerThread) throw new InvalidOperationException("Native glass must run on the original UI thread.");
    }

    private static void ClearVisual()
    {
        var old = activeWindow;
        activeWindow = IntPtr.Zero;
        previousWidth = previousHeight = previousRadius = 0;
        // Clear references before disposing so a later application may retry.
        var t = target; var v = visual; var c = clip; var g = geometry; var b = brush;
        target = null; visual = null; clip = null; geometry = null; brush = null;
        if (t != null) { try { t.Root = null; } catch { } }
        foreach (var item in new IDisposable?[] { v, c, g, b, t })
            try { item?.Dispose(); } catch { }
        if (OwnWindow(old))
        {
            int disable = 0;
            DwmSetWindowAttribute(old, UseHostBackdropBrush, ref disable, sizeof(int));
        }
    }

    [UnmanagedCallersOnly]
    public static int Apply(IntPtr hwnd, int radiusDip)
    {
        try
        {
            CheckThread();
            if (!OwnWindow(hwnd) || radiusDip <= 0 || radiusDip > 256 ||
                !GetClientRect(hwnd, out var rect)) return unchecked((int)0x80070057);
            int width = rect.Right - rect.Left, height = rect.Bottom - rect.Top;
            uint dpi = GetDpiForWindow(hwnd);
            if (width <= 0 || height <= 0 || dpi == 0) return unchecked((int)0x80070057);
            int radius = Math.Clamp((int)Math.Round(radiusDip * dpi / 96.0), 1, Math.Max(1, Math.Min(width, height) / 2));
            if (target != null && hwnd == activeWindow && width == previousWidth &&
                height == previousHeight && radius == previousRadius) return 0; // no compositor mutation on moves
            if (activeWindow != hwnd || target == null)
            {
                ClearVisual();
                if (DispatcherQueue.GetForCurrentThread() == null && queue == IntPtr.Zero)
                    Check(CreateDispatcherQueueController(new QueueOptions { Size = 12, Thread = 2, Apartment = 2 }, out queue));
                compositor ??= new Compositor();
                activeWindow = hwnd;
                int enable = 1;
                Check(DwmSetWindowAttribute(hwnd, UseHostBackdropBrush, ref enable, sizeof(int)));
                var unknown = ((IWinRTObject)compositor).NativeObject.ThisPtr;
                Guid iid = DesktopInterop;
                Check(Marshal.QueryInterface(unknown, in iid, out IntPtr interop));
                try
                {
                    var create = Marshal.GetDelegateForFunctionPointer<CreateTarget>(
                        Marshal.ReadIntPtr(Marshal.ReadIntPtr(interop), 3 * IntPtr.Size));
                    // Bottom composition target, behind Chromium's existing UI.
                    Check(create(interop, hwnd, 0, out var raw));
                    try { target = MarshalInspectable<DesktopWindowTarget>.FromAbi(raw); }
                    finally { Marshal.Release(raw); }
                }
                finally { Marshal.Release(interop); }
                visual = compositor.CreateSpriteVisual();
                geometry = compositor.CreateRoundedRectangleGeometry();
                clip = compositor.CreateGeometricClip(geometry);
                brush = compositor.CreateHostBackdropBrush();
                visual.Clip = clip;
                visual.Brush = brush;
            }
            geometry!.Size = new Vector2(width, height);
            geometry.CornerRadius = new Vector2(radius, radius);
            visual!.Size = geometry.Size;
            if (target!.Root == null) target.Root = visual;
            previousWidth = width; previousHeight = height; previousRadius = radius;
            return 1;
        }
        catch (Exception e) { try { ClearVisual(); } catch { } return e.HResult; }
    }

    [UnmanagedCallersOnly]
    public static int Clear(IntPtr hwnd)
    {
        try
        {
            CheckThread();
            if (activeWindow == hwnd) ClearVisual();
            return 0;
        }
        catch (Exception e) { return e.HResult; }
    }
}

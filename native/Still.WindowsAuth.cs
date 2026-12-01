using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;

[assembly: System.Reflection.AssemblyTitle("Still Windows Hello")]
[assembly: System.Reflection.AssemblyDescription("System user verification for Still password access")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]

// The helper never receives a saved password, PIN, biometric, or vault key.
// All verification is performed by the Windows UserConsentVerifier broker.
internal static class WindowsAuth {
    static string phase = "start";
    [DllImport("combase.dll")] static extern int RoInitialize(uint type);
    [DllImport("combase.dll")] static extern void RoUninitialize();
    [DllImport("combase.dll", CharSet = CharSet.Unicode)] static extern int WindowsCreateString(string text, uint length, out IntPtr value);
    [DllImport("combase.dll")] static extern int WindowsDeleteString(IntPtr value);
    [DllImport("combase.dll")] static extern int RoGetActivationFactory(IntPtr classId, ref Guid iid, out IntPtr factory);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(uint exStyle, string className, string caption, uint style, int x, int y, int width, int height, IntPtr owner, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool PeekMessage(out Message message, IntPtr window, uint min, uint max, uint remove);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref Message message);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref Message message);
    [StructLayout(LayoutKind.Sequential)] struct Message { public IntPtr window; public uint type; public UIntPtr wParam; public IntPtr lParam; public uint time; public int x, y; public uint privateData; }
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int BeginCheck(IntPtr self, out IntPtr operation);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int BeginVerify(IntPtr self, IntPtr window, IntPtr message, ref Guid resultId, out IntPtr operation);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int ReadInt(IntPtr self, out int value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int NoArgs(IntPtr self);
    static readonly Guid StaticsID = new Guid("af4f3f91-564c-4ddc-b8b5-973447627c65");
    static readonly Guid InteropID = new Guid("39e050c3-4e74-441a-8dc0-b81104df949c");
    static readonly Guid AsyncInfoID = new Guid("00000036-0000-0000-c000-000000000046");
    // WinRT parameterized IID for IAsyncOperation<UserConsentVerificationResult>.
    static readonly Guid ResultID = new Guid("fd596ffd-2318-558f-9dbe-d21df43764a5");
    static T Method<T>(IntPtr obj, int slot) where T : class {
        return Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(obj), slot * IntPtr.Size), typeof(T)) as T;
    }
    static IntPtr Factory(Guid id) {
        const string name = "Windows.Security.Credentials.UI.UserConsentVerifier";
        IntPtr text = IntPtr.Zero, factory = IntPtr.Zero;
        try { Marshal.ThrowExceptionForHR(WindowsCreateString(name, (uint)name.Length, out text)); phase = "factory-" + id.ToString(); Marshal.ThrowExceptionForHR(RoGetActivationFactory(text, ref id, out factory)); return factory; }
        finally { if (text != IntPtr.Zero) WindowsDeleteString(text); }
    }
    static int Result(IntPtr operation, int timeout) {
        IntPtr info = IntPtr.Zero; Guid id = AsyncInfoID;
        phase = "async-info"; Marshal.ThrowExceptionForHR(Marshal.QueryInterface(operation, ref id, out info));
        try {
            Stopwatch timer = Stopwatch.StartNew(); int status;
            do {
                Marshal.ThrowExceptionForHR(Method<ReadInt>(info, 7)(info, out status));
                if (status != 0) break;
                if (timer.ElapsedMilliseconds > timeout) { Method<NoArgs>(info, 9)(info); throw new TimeoutException(); }
                Message message; while (PeekMessage(out message, IntPtr.Zero, 0, 0, 1)) { TranslateMessage(ref message); DispatchMessage(ref message); }
                Thread.Sleep(20);
            } while (true);
            if (status == 2) return 6;
            if (status != 1) { int error; Marshal.ThrowExceptionForHR(Method<ReadInt>(info, 8)(info, out error)); Marshal.ThrowExceptionForHR(error); throw new InvalidOperationException(); }
            phase = "async-result"; int result; Marshal.ThrowExceptionForHR(Method<ReadInt>(operation, 8)(operation, out result)); return result;
        } finally { if (info != IntPtr.Zero) Marshal.Release(info); }
    }
    static int Availability() {
        IntPtr factory = IntPtr.Zero, operation = IntPtr.Zero;
        try { factory = Factory(StaticsID); Marshal.ThrowExceptionForHR(Method<BeginCheck>(factory, 6)(factory, out operation)); return Result(operation, 10000); }
        finally { if (operation != IntPtr.Zero) Marshal.Release(operation); if (factory != IntPtr.Zero) Marshal.Release(factory); }
    }
    static int Verify(IntPtr owner, string reason) {
        IntPtr factory = IntPtr.Zero, operation = IntPtr.Zero, message = IntPtr.Zero, helperWindow = IntPtr.Zero;
        try {
            // An owned HWND in this process satisfies WinRT's desktop window ownership.
            // It is never shown and creates no extra taskbar button.
            helperWindow = CreateWindowEx(0x80, "STATIC", "Still Windows Hello", 0x80000000, 0, 0, 1, 1, owner, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (helperWindow == IntPtr.Zero) throw new InvalidOperationException("Cannot create owner window");
            factory = Factory(InteropID); Guid id = ResultID;
            Marshal.ThrowExceptionForHR(WindowsCreateString(reason, (uint)reason.Length, out message));
            Marshal.ThrowExceptionForHR(Method<BeginVerify>(factory, 6)(factory, helperWindow, message, ref id, out operation));
            return Result(operation, 110000);
        } finally {
            if (operation != IntPtr.Zero) Marshal.Release(operation); if (factory != IntPtr.Zero) Marshal.Release(factory);
            if (message != IntPtr.Zero) WindowsDeleteString(message); if (helperWindow != IntPtr.Zero) DestroyWindow(helperWindow);
        }
    }
    static void Reply(string nonce, string status, int code) { Console.WriteLine("{\"nonce\":\"" + nonce + "\",\"status\":\"" + status + "\",\"code\":" + code + "}"); }
    [MTAThread] static int Main() {
        string nonce = ""; bool initialized = false;
        try {
            string command = Console.ReadLine(); nonce = Console.ReadLine();
            if (nonce == null || !Regex.IsMatch(nonce, "\\A[a-f0-9]{64}\\z")) return 2;
            Marshal.ThrowExceptionForHR(RoInitialize(1)); initialized = true;
            int availability = Availability();
            if (command == "check") { IntPtr factory = Factory(InteropID); Marshal.Release(factory); Reply(nonce, "availability", availability); return 0; }
            if (command != "verify") return 2;
            if (availability != 0) { Reply(nonce, "unavailable", availability); return 0; }
            long handle; uint expectedPID, actualPID;
            if (!long.TryParse(Console.ReadLine(), out handle) || !uint.TryParse(Console.ReadLine(), out expectedPID)) return 2;
            IntPtr owner = new IntPtr(handle);
            if (!IsWindow(owner)) return 2;
            GetWindowThreadProcessId(owner, out actualPID); if (actualPID != expectedPID) return 2;
            string reason = System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(Console.ReadLine()));
            if (reason.Length < 1 || reason.Length > 1000) return 2;
            int result = Verify(owner, reason); Reply(nonce, result == 0 ? "verified" : "denied", result); return 0;
        } catch (Exception error) { Console.Error.WriteLine(phase); if (Regex.IsMatch(nonce ?? "", "\\A[a-f0-9]{64}\\z")) Reply(nonce, "error", Marshal.GetHRForException(error)); return 1; }
        finally { if (initialized) RoUninitialize(); }
    }
}

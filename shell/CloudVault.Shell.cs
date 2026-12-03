// CloudVault Explorer handler: the DropTarget of the context-menu verb "CloudVault로 구글 드라이브에 업로드".
// An in-process COM server (.NET Framework 4, loaded into Explorer through mscoree.dll): when the verb is used, Explorer
// creates UploadDropTarget and simulates a drop of the selected items on it. Drop writes the paths to a list file in the
// inbox and starts CloudVault with --upload-list "<list file>"; everything else is the app's job.
//
// Rules, because this code runs inside Explorer and lives as long as Explorer does:
// - the constructor does nothing (a failure there becomes an Explorer error window);
// - every method body is wrapped in try/catch: no exception leaves the handler;
// - no static fields (nothing outlives one call);
// - no threads except the short-lived one that shows the failure message;
// - nothing slow in Drop: no network, no rclone, no reading user files, no waiting.
// Never change the list format v1 or the arguments: an old copy of this DLL can stay loaded in Explorer until Explorer
// restarts, and the app keeps accepting what it sends.
//
// The installer writes the settings on this class's own CLSID key, HKCU\Software\Classes\CLSID\{GUID}: Exe (full path
// of CloudVault.exe), Inbox (folder of the list files) and Args (extra arguments, empty when installed). The test build
// (TEST_HANDLER, assembly CloudVault.Shell.Test) has the test CLSID, so it reads the test registration.
// C# 5 only (csc.exe of .NET Framework 4).
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using IDataObject = System.Runtime.InteropServices.ComTypes.IDataObject;

namespace CloudVault.Shell
{
    [StructLayout(LayoutKind.Sequential)]
    public struct POINTL
    {
        public int x;
        public int y;
    }

    [ComImport, Guid("00000122-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IDropTarget
    {
        [PreserveSig] int DragEnter([In, MarshalAs(UnmanagedType.Interface)] IDataObject pDataObj, [In] int grfKeyState, [In] POINTL pt, [In, Out] ref int pdwEffect);
        [PreserveSig] int DragOver([In] int grfKeyState, [In] POINTL pt, [In, Out] ref int pdwEffect);
        [PreserveSig] int DragLeave();
        [PreserveSig] int Drop([In, MarshalAs(UnmanagedType.Interface)] IDataObject pDataObj, [In] int grfKeyState, [In] POINTL pt, [In, Out] ref int pdwEffect);
    }

#if TEST_HANDLER
    [ComVisible(true), Guid("DCF1B229-F261-4662-A658-6CF91AE6FEE8"), ClassInterface(ClassInterfaceType.None)]
#else
    [ComVisible(true), Guid("A845F44F-9CDA-4D69-8B0C-6458DC5C0072"), ClassInterface(ClassInterfaceType.None)]
#endif
    public class UploadDropTarget : IDropTarget
    {
        // Explorer creates the handler for each use of the verb: do nothing here (and no field initializers).
        public UploadDropTarget()
        {
        }

        public int DragEnter(IDataObject pDataObj, int grfKeyState, POINTL pt, ref int pdwEffect)
        {
            try
            {
                pdwEffect = 1; // DROPEFFECT_COPY: Explorer only calls Drop on a target that takes the items
            }
            catch (Exception)
            {
            }
            return 0; // S_OK
        }

        public int DragOver(int grfKeyState, POINTL pt, ref int pdwEffect)
        {
            try
            {
                pdwEffect = 1;
            }
            catch (Exception)
            {
            }
            return 0;
        }

        public int DragLeave()
        {
            try
            {
                // Nothing to let go of: the handler keeps nothing between calls.
            }
            catch (Exception)
            {
            }
            return 0;
        }

        // Called on the thread of the Explorer window, which waits for it: write the list, start CloudVault, return.
        // A failure is logged and told from another thread, and Drop still returns S_OK. The settings are read first, so
        // that a failure further on is still logged beside this registration's inbox.
        public int Drop(IDataObject pDataObj, int grfKeyState, POINTL pt, ref int pdwEffect)
        {
            int count = 0;
            string inbox = null;
            try
            {
                pdwEffect = 1;
                string exe, args;
                ReadSettings(out exe, out inbox, out args);
                List<string> paths = UploadRequest.ReadPaths(pDataObj);
                count = paths.Count;
                if (count == 0) throw new InvalidOperationException("선택한 항목의 경로를 읽지 못했습니다.");
                if (string.IsNullOrWhiteSpace(exe) || string.IsNullOrWhiteSpace(inbox))
                    throw new InvalidOperationException("설치 정보를 찾지 못했습니다. CloudVault 를 다시 설치해 주세요.");
                if (!File.Exists(exe))
                    throw new FileNotFoundException("CloudVault.exe 를 찾지 못했습니다. CloudVault 를 다시 설치해 주세요.");
                UploadRequest.Start(exe, args, UploadRequest.WriteList(inbox, paths));
            }
            catch (Exception e)
            {
                UploadFailure.Report(inbox, count, e);
            }
            return 0;
        }

        // Exe, Inbox and Args on this class's own CLSID key, null when missing. Read from the 64-bit view of HKCU even in a
        // 32-bit host (a 32-bit app's file dialog, where the key itself is the WOW6432Node copy), so the values have one
        // source.
        void ReadSettings(out string exe, out string inbox, out string args)
        {
            string key = @"Software\Classes\CLSID\" + typeof(UploadDropTarget).GUID.ToString("B").ToUpperInvariant();
            using (RegistryKey user = RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64))
            using (RegistryKey settings = user.OpenSubKey(key))
            {
                exe = settings == null ? null : settings.GetValue("Exe") as string;
                inbox = settings == null ? null : settings.GetValue("Inbox") as string;
                args = settings == null ? null : settings.GetValue("Args") as string;
            }
        }
    }

    // What the handler hands to the app: the list file (format v1) and the arguments CloudVault.exe is started with.
    public static class UploadRequest
    {
        // Every path of the selection, in order, from the CF_HDROP that Explorer hands to Drop. The block is copied out
        // once and walked in one pass: DragQueryFileW per index walks the list from its start each time, which takes
        // seconds for thousands of items on Explorer's thread. A malformed block cannot make it read past its end.
        public static List<string> ReadPaths(IDataObject data)
        {
            FORMATETC format = new FORMATETC();
            format.cfFormat = 15; // CF_HDROP
            format.dwAspect = DVASPECT.DVASPECT_CONTENT;
            format.lindex = -1;
            format.ptd = IntPtr.Zero;
            format.tymed = TYMED.TYMED_HGLOBAL;
            STGMEDIUM medium;
            data.GetData(ref format, out medium);
            try
            {
                // Anything but an HGLOBAL is no CF_HDROP: no paths.
                if (medium.tymed != TYMED.TYMED_HGLOBAL) return new List<string>();
                // DROPFILES, 20 bytes: pFiles (DWORD) at 0, pt (POINT) at 4, fNC (BOOL) at 12, fWide (BOOL) at 16.
                byte[] block = CopyBlock(medium.unionmember);
                if (block.Length < 20) return new List<string>();
                if (BitConverter.ToInt32(block, 16) == 0) return ReadAnsiPaths(medium.unionmember);
                return ParseWidePaths(block, BitConverter.ToInt32(block, 0));
            }
            finally
            {
                NativeMethods.ReleaseStgMedium(ref medium);
            }
        }

        // The whole block (GlobalSize bytes), copied while it is locked.
        static byte[] CopyBlock(IntPtr handle)
        {
            IntPtr start = NativeMethods.GlobalLock(handle);
            if (start == IntPtr.Zero) return new byte[0];
            try
            {
                byte[] block = new byte[checked((int)NativeMethods.GlobalSize(handle).ToUInt64())];
                Marshal.Copy(start, block, 0, block.Length);
                return block;
            }
            finally
            {
                NativeMethods.GlobalUnlock(handle);
            }
        }

        // The NUL-terminated UTF-16 names from offset pFiles, up to the empty name. Stops at the end of the block: a name
        // whose NUL is not inside the block is left out.
        static List<string> ParseWidePaths(byte[] block, int pFiles)
        {
            List<string> paths = new List<string>();
            if (pFiles < 20 || pFiles > block.Length) return paths;
            char[] text = new char[(block.Length - pFiles) / 2];
            Buffer.BlockCopy(block, pFiles, text, 0, text.Length * 2);
            int start = 0;
            for (int i = 0; i < text.Length; i++)
            {
                if (text[i] != '\0') continue;
                if (i == start) break; // the empty name ends the list
                paths.Add(new string(text, start, i - start));
                start = i + 1;
            }
            return paths;
        }

        // An ANSI CF_HDROP (fWide 0; Explorer does not make them): DragQueryFileW converts each name.
        static List<string> ReadAnsiPaths(IntPtr drop)
        {
            List<string> paths = new List<string>();
            uint count = NativeMethods.DragQueryFile(drop, 0xFFFFFFFF, null, 0);
            for (uint i = 0; i < count; i++)
            {
                uint length = NativeMethods.DragQueryFile(drop, i, null, 0);
                StringBuilder path = new StringBuilder((int)length + 1);
                NativeMethods.DragQueryFile(drop, i, path, length + 1);
                paths.Add(path.ToString());
            }
            return paths;
        }

        // Writes a new list file in the inbox (made if missing) and returns its full path: yyyyMMdd-HHmmss-<8 hex>.txt in
        // local time, UTF-8 without BOM, the header line and then one path per line, every line ending in CRLF.
        public static string WriteList(string inbox, IList<string> paths)
        {
            Directory.CreateDirectory(inbox);
            string name = DateTime.Now.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture) + "-"
                + Guid.NewGuid().ToString("N").Substring(0, 8) + ".txt";
            string file = Path.Combine(inbox, name);
            // CreateNew: never write over another request's list.
            using (FileStream stream = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (StreamWriter writer = new StreamWriter(stream, new UTF8Encoding(false)))
            {
                writer.Write("cloudvault-upload-list v1\r\n");
                foreach (string path in paths)
                {
                    writer.Write(path);
                    writer.Write("\r\n");
                }
            }
            return file;
        }

        // One process per request: CreateProcessW runs the exe with CommandLine(...) in the exe's folder, with this
        // process's environment as it is, and lets it inherit no handle. The handler also runs in other apps' file
        // dialogs; an app started with redirected standard streams holds inheritable pipe handles, and a long-lived
        // CloudVault holding them would leave that app's parent waiting for ever. The handles CreateProcessW returns
        // are closed at once: nothing waits for CloudVault.
        public static void Start(string exe, string args, string listFile)
        {
            STARTUPINFO startup = new STARTUPINFO();
            startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            // CreateProcessW may write to the command line: a buffer, not a string.
            StringBuilder commandLine = new StringBuilder(CommandLine(exe, args, listFile));
            PROCESS_INFORMATION process;
            if (!NativeMethods.CreateProcess(exe, commandLine, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero,
                    Path.GetDirectoryName(exe), ref startup, out process))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            NativeMethods.CloseHandle(process.hThread);
            NativeMethods.CloseHandle(process.hProcess);
        }

        // What CloudVault.exe is started with besides its own path: <args> --upload-list "<list file>", or only the switch
        // when Args is empty. A list file's path never ends in a backslash, so the closing quote stays a quote.
        public static string Arguments(string args, string listFile)
        {
            string extra = args == null ? "" : args.Trim();
            return (extra.Length == 0 ? "" : extra + " ") + "--upload-list \"" + listFile + "\"";
        }

        // The whole command line the app receives: "<exe>" <args> --upload-list "<list file>".
        public static string CommandLine(string exe, string args, string listFile)
        {
            return "\"" + exe + "\" " + Arguments(args, listFile);
        }
    }

    // A failed request leaves one line in <Inbox>\..\logs\shell.log (the number of items, never a path) and a message box.
    // The box comes from a short-lived background thread, never from Explorer's thread: Drop runs on the thread of an
    // Explorer window, and a box shown there would stop that window until it is closed.
    public static class UploadFailure
    {
        // <ISO time, UTC> 우클릭 요청 실패 (<count>개): <exception type>: <reason>
        public static string LogLine(DateTime utc, int count, Exception error)
        {
            return utc.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture)
                + " 우클릭 요청 실패 (" + count.ToString(CultureInfo.InvariantCulture) + "개): "
                + error.GetType().Name + ": " + Reason(error);
        }

        public static string Message(Exception error)
        {
            return "CloudVault 를 시작하지 못했습니다: " + Reason(error);
        }

        // <Inbox>\..\logs\shell.log: the logs folder of the profile the registration sends its requests to (the installed
        // app's Inbox is %APPDATA%\cloudvault\inbox; a test registration's is in its sandbox profile). Only when the Inbox
        // setting could not be read: %APPDATA%\cloudvault\logs\shell.log.
        public static string LogPathFor(string inbox)
        {
            if (string.IsNullOrWhiteSpace(inbox))
                return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "cloudvault", "logs", "shell.log");
            return Path.GetFullPath(Path.Combine(inbox, @"..\logs\shell.log"));
        }

        // Logs and tells the failure without waiting for anything. Never throws. An Inbox that is no valid path gets no
        // log line (the message box still shows).
        internal static void Report(string inbox, int count, Exception error)
        {
            try
            {
                string log = LogPathFor(inbox);
                Directory.CreateDirectory(Path.GetDirectoryName(log));
                File.AppendAllText(log, LogLine(DateTime.UtcNow, count, error) + "\n", new UTF8Encoding(false));
            }
            catch (Exception)
            {
                // The message box still tells the user.
            }
            try
            {
                Thread thread = new Thread(new ParameterizedThreadStart(Show));
                thread.IsBackground = true;
                thread.Start(Message(error));
            }
            catch (Exception)
            {
            }
        }

        static void Show(object text)
        {
            try
            {
                // MB_ICONERROR | MB_SETFOREGROUND | MB_TOPMOST: the box has no owner window, so bring it up front.
                NativeMethods.MessageBox(IntPtr.Zero, (string)text, "CloudVault", 0x10 | 0x10000 | 0x40000);
            }
            catch (Exception)
            {
                // An exception left on this thread would end Explorer.
            }
        }

        // The exception's message on one line.
        static string Reason(Exception error)
        {
            string message = error.Message ?? "";
            return message.Replace("\r\n", " ").Replace('\r', ' ').Replace('\n', ' ').Trim();
        }
    }

    internal static class NativeMethods
    {
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, EntryPoint = "DragQueryFileW")]
        internal static extern uint DragQueryFile(IntPtr hDrop, uint iFile, StringBuilder lpszFile, uint cch);

        [DllImport("ole32.dll")]
        internal static extern void ReleaseStgMedium(ref STGMEDIUM pmedium);

        [DllImport("kernel32.dll")]
        internal static extern IntPtr GlobalLock(IntPtr hMem);

        [DllImport("kernel32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool GlobalUnlock(IntPtr hMem);

        [DllImport("kernel32.dll")]
        internal static extern UIntPtr GlobalSize(IntPtr hMem);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "MessageBoxW")]
        internal static extern int MessageBox(IntPtr hWnd, string lpText, string lpCaption, uint uType);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateProcessW")]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool CreateProcess(string lpApplicationName, StringBuilder lpCommandLine,
            IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, [MarshalAs(UnmanagedType.Bool)] bool bInheritHandles,
            uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, [In] ref STARTUPINFO lpStartupInfo,
            out PROCESS_INFORMATION lpProcessInformation);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool CloseHandle(IntPtr hObject);
    }

// The native side fills or reads these fields; C# never assigns most of them.
#pragma warning disable 0649
    [StructLayout(LayoutKind.Sequential)]
    internal struct STARTUPINFO
    {
        public int cb;
        public IntPtr lpReserved;
        public IntPtr lpDesktop;
        public IntPtr lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }
#pragma warning restore 0649
}

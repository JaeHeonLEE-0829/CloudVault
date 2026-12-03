// Test-only harness for tests/shell-handler.test.ts: runs one function of the Explorer handler and prints the result to
// stdout as UTF-8. Never installed, never registered. C# 5 (csc.exe of .NET Framework 4).
//   write-list <inbox> <paths file> [times]    UploadRequest.WriteList, prints each list file
//   command-line <exe> <args> <list file>      UploadRequest.CommandLine, then UploadRequest.Arguments
//   read-drop <paths file>                     UploadRequest.ReadPaths on a CF_HDROP made of the paths
//   failure-text <utc time> <count> <message>  UploadFailure.LogLine, then UploadFailure.Message (an IOException)
//   log-path [inbox]                           UploadFailure.LogPathFor (no inbox: null)
//   static-fields <dll> <class>                static fields of the class, and static non-constant fields of the DLL
//   contract <dll> <class>                     GUID, assembly name and version, COM visibility, IDropTarget
// A paths file is UTF-8 with one path per line.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using CloudVault.Shell;
using IDataObject = System.Runtime.InteropServices.ComTypes.IDataObject;

static class ShellHarness
{
    static int Main(string[] args)
    {
        try
        {
            string command = args.Length > 0 ? args[0] : "";
            if (command == "write-list")
                return Print(WriteList(args[1], args[2], args.Length > 3 ? int.Parse(args[3], CultureInfo.InvariantCulture) : 1));
            if (command == "command-line")
                return Print(UploadRequest.CommandLine(args[1], args[2], args[3]) + "\n" + UploadRequest.Arguments(args[2], args[3]));
            if (command == "read-drop")
                return Print(string.Join("\n", UploadRequest.ReadPaths(new FakeDrop(ReadLines(args[1])))));
            if (command == "failure-text")
                return Print(FailureText(args[1], args[2], args[3]));
            if (command == "log-path")
                return Print(UploadFailure.LogPathFor(args.Length > 1 ? args[1] : null));
            if (command == "static-fields")
                return Print(StaticFields(args[1], args[2]));
            if (command == "contract")
                return Print(Contract(args[1], args[2]));
            Console.Error.WriteLine("unknown command: " + command);
            return 2;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e.ToString());
            return 1;
        }
    }

    static int Print(string text)
    {
        byte[] bytes = new UTF8Encoding(false).GetBytes(text);
        using (Stream output = Console.OpenStandardOutput())
        {
            output.Write(bytes, 0, bytes.Length);
        }
        return 0;
    }

    static string[] ReadLines(string file)
    {
        return File.ReadAllText(file, new UTF8Encoding(false)).Split('\n');
    }

    static string WriteList(string inbox, string pathsFile, int times)
    {
        string[] paths = ReadLines(pathsFile);
        List<string> lists = new List<string>();
        for (int i = 0; i < times; i++) lists.Add(UploadRequest.WriteList(inbox, paths));
        return string.Join("\n", lists);
    }

    static string FailureText(string time, string count, string message)
    {
        DateTime utc = DateTime.Parse(time, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal);
        Exception error = new IOException(message);
        return UploadFailure.LogLine(utc, int.Parse(count, CultureInfo.InvariantCulture), error) + "\n" + UploadFailure.Message(error);
    }

    static string StaticFields(string dll, string className)
    {
        Assembly assembly = Assembly.LoadFrom(dll);
        Type handler = assembly.GetType(className, true);
        BindingFlags statics = BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
        int state = 0;
        foreach (Type type in assembly.GetTypes())
        {
            foreach (FieldInfo field in type.GetFields(statics))
            {
                if (!field.IsLiteral) state++;
            }
        }
        return "handler=" + handler.GetFields(statics).Length + "\nassembly=" + state;
    }

    static string Contract(string dll, string className)
    {
        Assembly assembly = Assembly.LoadFrom(dll);
        Type handler = assembly.GetType(className, true);
        AssemblyName name = assembly.GetName();
        Guid iidDropTarget = new Guid("00000122-0000-0000-C000-000000000046");
        bool dropTarget = false;
        foreach (Type face in handler.GetInterfaces())
        {
            if (face.GUID == iidDropTarget) dropTarget = true;
        }
        return "guid=" + handler.GUID.ToString("B").ToUpperInvariant()
            + "\nassembly=" + name.Name
            + "\nversion=" + name.Version
            + "\ncomVisible=" + Marshal.IsTypeVisibleFromCom(handler)
            + "\ndropTarget=" + dropTarget;
    }
}

// Hands out its paths as CF_HDROP (a DROPFILES header and the wide names), the way Explorer's selection does.
sealed class FakeDrop : IDataObject
{
    readonly IList<string> paths;

    public FakeDrop(IList<string> paths)
    {
        this.paths = paths;
    }

    public void GetData(ref FORMATETC format, out STGMEDIUM medium)
    {
        if (format.cfFormat != 15 || (format.tymed & TYMED.TYMED_HGLOBAL) == 0)
            throw new COMException("only CF_HDROP in an HGLOBAL", unchecked((int)0x80040064)); // DV_E_FORMATETC
        StringBuilder names = new StringBuilder();
        foreach (string path in paths) names.Append(path).Append('\0');
        names.Append('\0');
        byte[] bytes = Encoding.Unicode.GetBytes(names.ToString());
        IntPtr handle = GlobalAlloc(0x0042, new UIntPtr((uint)(20 + bytes.Length))); // GHND: movable, zeroed
        IntPtr data = GlobalLock(handle);
        Marshal.WriteInt32(data, 0, 20); // DROPFILES.pFiles: the names follow the 20-byte header
        Marshal.WriteInt32(data, 16, 1); // DROPFILES.fWide
        Marshal.Copy(bytes, 0, IntPtr.Add(data, 20), bytes.Length);
        GlobalUnlock(handle);
        medium = new STGMEDIUM();
        medium.tymed = TYMED.TYMED_HGLOBAL;
        medium.unionmember = handle;
        medium.pUnkForRelease = null;
    }

    public void GetDataHere(ref FORMATETC format, ref STGMEDIUM medium) { throw new NotImplementedException(); }
    public int QueryGetData(ref FORMATETC format) { throw new NotImplementedException(); }
    public int GetCanonicalFormatEtc(ref FORMATETC formatIn, out FORMATETC formatOut) { throw new NotImplementedException(); }
    public void SetData(ref FORMATETC formatIn, ref STGMEDIUM medium, bool release) { throw new NotImplementedException(); }
    public IEnumFORMATETC EnumFormatEtc(DATADIR direction) { throw new NotImplementedException(); }
    public int DAdvise(ref FORMATETC pFormatetc, ADVF advf, IAdviseSink adviseSink, out int connection) { throw new NotImplementedException(); }
    public void DUnadvise(int connection) { throw new NotImplementedException(); }
    public int EnumDAdvise(out IEnumSTATDATA enumAdvise) { throw new NotImplementedException(); }

    [DllImport("kernel32.dll")]
    static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);

    [DllImport("kernel32.dll")]
    static extern IntPtr GlobalLock(IntPtr handle);

    [DllImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GlobalUnlock(IntPtr handle);
}

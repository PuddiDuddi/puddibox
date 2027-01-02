# Files that Git ignores: neither "git status" nor a diff shows a change in them, so the launcher compares them
# itself. Functions only, so tests can load this file. They need Invoke-GitRead of claude-box.ps1.

# PowerShell alone is too slow for tens of thousands of files. C# 5, for Windows PowerShell.
function Initialize-FileScan {
    if ('PuddiboxFiles' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;
public class PuddiboxItem { public string Name; public FileAttributes Attributes; public long Size, Written, Created; }
public class PuddiboxFinding { public string Path, Change, Detail; }
public static class PuddiboxFiles {
    class Entry { public bool Ignored; public long Size; public long Time; public string Hash = ""; }
    static readonly StringComparer Any = StringComparer.OrdinalIgnoreCase;
    /// Files compared by size and date only in the last call.
    public static int Weak;

    public static HashSet<string> Folders(IEnumerable<string> paths) {
        var set = new HashSet<string>(Any);
        foreach (var p in paths) AddParents(set, p);
        return set;
    }
    /// Also the paths themselves: Git lists a submodule as one entry without a slash.
    public static HashSet<string> Tracked(string[] paths) {
        var set = Folders(paths);
        foreach (var p in paths) set.Add(p);
        return set;
    }
    static void AddParents(HashSet<string> set, string path) {
        for (int i = path.LastIndexOf('/'); i > 0; i = path.LastIndexOf('/', i - 1))
            if (!set.Add(path.Substring(0, i))) return;
    }
    static bool Under(HashSet<string> folders, string path) {
        for (int i = path.IndexOf('/'); i > 0; i = path.IndexOf('/', i + 1))
            if (folders.Contains(path.Substring(0, i))) return true;
        return false;
    }
    static string Full(string root, string rel) { return root.TrimEnd('\\') + "\\" + rel.Replace('/', '\\'); }

    // .NET in Windows PowerShell refuses paths over 260 characters, and Windows drops a dot or a space at the end
    // of a name. The sandbox can make both, so files are listed and read with the \\?\ form, which has no such rules.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct FindData {
        public uint Attributes, CreatedLow, CreatedHigh, ReadLow, ReadHigh, WrittenLow, WrittenHigh, SizeHigh, SizeLow, Tag, Reserved;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string Short;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindFirstFileExW(string name, int level, out FindData data, int search, IntPtr filter, int flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool FindNextFileW(IntPtr find, out FindData data);
    [DllImport("kernel32.dll")]
    static extern bool FindClose(IntPtr find);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint how, uint flags, IntPtr template);

    public static string LongPath(string path) {
        path = path.Replace('/', '\\');
        if (path.StartsWith(@"\\?\")) return path;
        return path.StartsWith(@"\\") ? @"\\?\UNC\" + path.Substring(2) : @"\\?\" + path;
    }
    static PuddiboxItem Item(FindData d) {
        return new PuddiboxItem { Name = d.Name, Attributes = (FileAttributes)d.Attributes, Size = ((long)d.SizeHigh << 32) | d.SizeLow,
            Written = ((long)d.WrittenHigh << 32) | d.WrittenLow, Created = ((long)d.CreatedHigh << 32) | d.CreatedLow };
    }
    /// What is in a folder. Throws when Windows cannot list all of it.
    public static PuddiboxItem[] List(string folder) {
        FindData d;
        var list = new List<PuddiboxItem>();
        var find = FindFirstFileExW(LongPath(folder).TrimEnd('\\') + "\\*", 1, out d, 0, IntPtr.Zero, 2);
        int error = Marshal.GetLastWin32Error();
        if (find == new IntPtr(-1)) {
            if (error == 2) return list.ToArray();
            throw new IOException("the folder cannot be read (error " + error + ")");
        }
        try {
            do { if (d.Name != "." && d.Name != "..") list.Add(Item(d)); } while (FindNextFileW(find, out d));
            error = Marshal.GetLastWin32Error();
            if (error != 18) throw new IOException("the folder cannot be read to its end (error " + error + ")");
        } finally { FindClose(find); }
        return list.ToArray();
    }
    /// Opens a file, a folder or a link so that Windows refuses to delete, rename or replace it until the handle is closed.
    /// Reading and writing it stay possible. Only an access that counts as reading makes Windows compare the share modes.
    public static SafeFileHandle Hold(string path) {
        var h = CreateFileW(LongPath(path), 1, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
        if (h.IsInvalid) throw new IOException("Windows error " + Marshal.GetLastWin32Error());
        return h;
    }
    static FileStream OpenRead(string path) {
        var h = CreateFileW(LongPath(path), 0x80000000, 7, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (h.IsInvalid) throw new IOException("the file cannot be read");
        return new FileStream(h, FileAccess.Read);
    }
    public static byte[] ReadAll(string path) {
        using (var s = OpenRead(path)) using (var m = new MemoryStream()) { s.CopyTo(m); return m.ToArray(); }
    }
    /// SHA-256 as AB-CD-..., or "unreadable".
    public static string Sha(string path) {
        try { using (var s = OpenRead(path)) using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(s)); }
        catch (Exception) { return "unreadable"; }
    }
    public static string ShaText(string text) {
        using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(Encoding.UTF8.GetBytes(text)));
    }
    static readonly Regex Odd = new Regex(@"[. ]$|^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    /// A name that most programs on Windows cannot open, git among them, so no diff shows the file.
    public static bool OddName(string name) { return Odd.IsMatch(name); }

    /// Git names a repository inside an ignored folder, but not its files ("vendor/lib/").
    static HashSet<string> Expand(string root, string[] paths, HashSet<string> skip) {
        var all = new HashSet<string>(Any);
        foreach (var p in paths) {
            if (p.Length == 0) continue;
            if (!p.EndsWith("/")) { if (!Under(skip, p)) all.Add(p); continue; }
            var stack = new Stack<string>();
            stack.Push(p.TrimEnd('/'));
            while (stack.Count > 0) {
                var dir = stack.Pop();
                if (skip.Contains(dir) || Under(skip, dir)) continue;
                try {
                    foreach (var i in List(Full(root, dir))) {
                        var rel = dir + "/" + i.Name;
                        if ((i.Attributes & FileAttributes.Directory) == 0) all.Add(rel);
                        else if ((i.Attributes & FileAttributes.ReparsePoint) == 0 && !i.Name.Equals(".git", StringComparison.OrdinalIgnoreCase)) stack.Push(rel);
                    }
                } catch (IOException) { }   // the snapshot of the launcher walks these folders too, and reports one that it cannot read
            }
        }
        return all;
    }

    /// False: not there. A file that cannot be read has the size -1.
    static bool Look(string root, string rel, Entry e, out bool link) {
        link = false;
        FindData d;
        var find = FindFirstFileExW(LongPath(Full(root, rel)), 1, out d, 0, IntPtr.Zero, 0);
        if (find == new IntPtr(-1)) {
            int error = Marshal.GetLastWin32Error();
            if (error == 2 || error == 3) return false;
            e.Size = -1; e.Time = 0;
            return true;
        }
        FindClose(find);
        var f = Item(d);
        if ((f.Attributes & FileAttributes.Directory) != 0) return false;
        e.Size = f.Size; e.Time = f.Written;
        link = (f.Attributes & FileAttributes.ReparsePoint) != 0;
        return true;
    }
    static string Hash(string root, string rel) {
        try {
            using (var s = OpenRead(Full(root, rel)))
            using (var h = SHA256.Create()) return Convert.ToBase64String(h.ComputeHash(s));
        } catch (Exception) { return ""; }
    }

    /// Before the session. `others`: every file that Git does not track, so that one which was there before and
    /// is ignored only later does not count as new. They are not read.
    public static void Save(string root, string[] ignored, string[] others, string[] skipFolders, string file, string stamp, long perFile, long total) {
        var skip = new HashSet<string>(skipFolders, Any);
        var names = new List<string>(Expand(root, ignored, skip));
        names.Sort(StringComparer.Ordinal);
        var entries = new Entry[names.Count];
        var links = new bool[names.Count];
        Parallel.For(0, names.Count, i => { var e = new Entry { Ignored = true }; if (Look(root, names[i], e, out links[i])) entries[i] = e; });
        var read = new List<int>();
        long sum = 0;
        for (int i = 0; i < entries.Length; i++) {
            var e = entries[i];
            if (e == null || links[i] || e.Size < 0 || e.Size > perFile || sum + e.Size > total) continue;
            sum += e.Size;
            read.Add(i);
        }
        Parallel.ForEach(read, i => entries[i].Hash = Hash(root, names[i]));
        var known = new HashSet<string>(names, Any);
        var rest = new List<string>();
        foreach (var p in Expand(root, others, skip)) if (!known.Contains(p)) rest.Add(p);
        Weak = 0;
        using (var w = new BinaryWriter(File.Create(file), new UTF8Encoding(false))) {
            w.Write(stamp);
            int count = rest.Count;
            foreach (var e in entries) if (e != null) { count++; if (e.Hash.Length == 0) Weak++; }
            w.Write(count);
            for (int i = 0; i < entries.Length; i++) {
                var e = entries[i];
                if (e == null) continue;
                w.Write(names[i]); w.Write(true); w.Write(e.Size); w.Write(e.Time); w.Write(e.Hash);
            }
            foreach (var p in rest) { w.Write(p); w.Write(false); w.Write(0L); w.Write(0L); w.Write(""); }
        }
    }

    class Group { public int New, Changed, Hidden, Weak; public List<string> Names = new List<string>(); }

    /// After the session. `folders`: the topmost ignored ones, with a slash at the end. `pattern`: files that the
    /// other check reports one by one.
    public static PuddiboxFinding[] Compare(string root, string file, string stamp, string[] ignored, string[] folders, string[] tracked, string[] skipFolders, string pattern) {
        var skip = new HashSet<string>(skipFolders, Any);
        var old = new Dictionary<string, Entry>(Any);
        using (var r = new BinaryReader(File.OpenRead(file), new UTF8Encoding(false))) {
            if (r.ReadString() != stamp) throw new Exception("the list of the last session does not belong to this check");
            for (int n = r.ReadInt32(); n > 0; n--) {
                var name = r.ReadString();
                old[name] = new Entry { Ignored = r.ReadBoolean(), Size = r.ReadInt64(), Time = r.ReadInt64(), Hash = r.ReadString() };
            }
        }
        // Also what was ignored before and is not any more.
        var all = Expand(root, ignored, skip);
        foreach (var o in old) if (o.Value.Ignored) all.Add(o.Key);
        var names = new List<string>(all);
        names.Sort(StringComparer.Ordinal);
        // 0 same, 1 new, 2 changed, 3 was there and is ignored now, 4 same by size and date only
        var result = new int[names.Count];
        Parallel.For(0, names.Count, i => {
            var now = new Entry();
            bool link;
            if (!Look(root, names[i], now, out link)) return;
            Entry was;
            if (!old.TryGetValue(names[i], out was)) result[i] = 1;
            else if (!was.Ignored) result[i] = 3;
            else if (was.Size != now.Size) result[i] = 2;
            else if (was.Hash.Length > 0) result[i] = !link && Hash(root, names[i]) == was.Hash ? 0 : 2;
            else result[i] = was.Time != now.Time ? 2 : 4;
        });
        var top = new HashSet<string>(Any);
        foreach (var f in folders) if (f.EndsWith("/")) top.Add(f.TrimEnd('/'));
        var single = new Regex(pattern);
        var groups = new SortedDictionary<string, Group>(StringComparer.Ordinal);
        var weak = new List<string>();
        Weak = 0;
        for (int i = 0; i < names.Count; i++) {
            if (result[i] == 0) continue;
            if (result[i] == 4) { Weak++; weak.Add(names[i]); continue; }
            if (single.IsMatch(names[i])) continue;
            var key = GroupOf(names[i], top);
            Group g;
            if (!groups.TryGetValue(key, out g)) groups[key] = g = new Group();
            if (result[i] == 1) g.New++; else if (result[i] == 2) g.Changed++; else g.Hidden++;
            if (g.Names.Count < 3) g.Names.Add(key == "." ? names[i] : names[i].Substring(key.Length + 1));
        }
        foreach (var p in weak) { Group g; if (groups.TryGetValue(GroupOf(p, top), out g)) g.Weak++; }
        // "added" lets the user delete the whole folder, so nothing may have been in it before.
        var before = Folders(old.Keys);
        before.UnionWith(Tracked(tracked));
        foreach (var s in skipFolders) { before.Add(s); AddParents(before, s); }
        var found = new List<PuddiboxFinding>();
        foreach (var k in groups) {
            var g = k.Value;
            var parts = new List<string>();
            if (g.New > 0) parts.Add(g.New + " new");
            if (g.Changed > 0) parts.Add(g.Changed + " changed");
            if (g.Hidden > 0) parts.Add(g.Hidden + " hidden from Git since then");
            int count = g.New + g.Changed + g.Hidden;
            var text = string.Join(", ", parts) + ": " + string.Join(", ", g.Names) + (count > g.Names.Count ? ", ..." : "");
            if (g.Weak > 0) text += ". " + g.Weak + " more compared only by size and date, which the agent can fake";
            bool added = k.Key != "." && g.Changed + g.Hidden == 0 && !before.Contains(k.Key);
            found.Add(new PuddiboxFinding { Path = k.Key, Change = added ? "added" : "changed", Detail = text });
        }
        return found.ToArray();
    }
    /// The topmost ignored folder, or the folder of the file; "." is the project itself.
    static string GroupOf(string path, HashSet<string> top) {
        for (int i = path.IndexOf('/'); i > 0; i = path.IndexOf('/', i + 1)) {
            var dir = path.Substring(0, i);
            if (top.Contains(dir)) return dir;
        }
        int last = path.LastIndexOf('/');
        return last < 0 ? "." : path.Substring(0, last);
    }
}
'@
}

function Get-GitList([string]$Arguments) {
    $text = Invoke-GitRead "ls-files -z $Arguments" '' 0
    return , $text.Split([char[]]@([char]0), [StringSplitOptions]::RemoveEmptyEntries)
}

# Repositories inside the project, "sub/", with and without an entry in Git (a submodule). Git shows no change of
# a file in them, so they are compared like ignored files.
function Get-NestedRepositories {
    foreach ($p in (Get-GitList '-o')) { if ($p.EndsWith('/')) { $p } }
    foreach ($p in (Get-GitList '-s')) { if ($p -match '(?s)^160000 [^\t]*\t(.+)$') { "$($Matches[1])/" } }
}

# Notes the ignored files before a session. Returns the stamp for the snapshot, or '' when Git fails.
function Save-IgnoredFiles([string]$Root, [string[]]$Skip, [string]$File) {
    try {
        Initialize-FileScan
        $stamp = [guid]::NewGuid().ToString()
        [PuddiboxFiles]::Save($Root, [string[]]@((Get-GitList '-o -i --exclude-standard') + @(Get-NestedRepositories)), (Get-GitList '-o'), $Skip, $File, $stamp, 5MB, 500MB)
        return $stamp
    } catch {
        Write-Warning "The files that Git ignores could not be listed, so changes in them will not be reported after this session: $_"
        return ''
    }
}

# The findings of a session: one per folder. Throws when they could not be compared.
function Compare-IgnoredFiles([string]$Root, [string[]]$Skip, [string]$File, [string]$Stamp) {
    if (-not $Stamp) { throw 'there is no list from before the session' }
    Initialize-FileScan
    $nested = @(Get-NestedRepositories)
    $found = [PuddiboxFiles]::Compare($Root, $File, $Stamp, [string[]]@((Get-GitList '-o -i --exclude-standard') + $nested),
        [string[]]@((Get-GitList '-o -i --exclude-standard --directory') + $nested), (Get-GitList '-c'), $Skip, $ReviewPattern)
    foreach ($f in $found) {
        [pscustomobject]@{ change = $f.Change; path = $f.Path; detail = $f.Detail; inGit = $false
            reason = 'Git ignores these files, or they are in another repository, so no diff shows the change. Programs on Windows can run them, for example a build.' }
    }
}

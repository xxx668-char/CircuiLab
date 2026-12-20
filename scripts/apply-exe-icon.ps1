param(
  [Parameter(Mandatory = $true)][string]$ExePath,
  [Parameter(Mandatory = $true)][string]$IcoPath
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public static class PeIconUpdater {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr BeginUpdateResourceW(string pFileName, bool bDeleteExistingResources);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool EndUpdateResourceW(IntPtr hUpdate, bool fDiscard);

  static readonly IntPtr RT_ICON = (IntPtr)3;
  static readonly IntPtr RT_GROUP_ICON = (IntPtr)14;
  const ushort LANG_EN_US = 1033;

  public static int Apply(string exePath, string icoPath) {
    byte[] ico = File.ReadAllBytes(icoPath);
    if (ico.Length < 6) throw new InvalidDataException("ICO file too small");
    ushort reserved = BitConverter.ToUInt16(ico, 0);
    ushort type = BitConverter.ToUInt16(ico, 2);
    ushort count = BitConverter.ToUInt16(ico, 4);
    if (reserved != 0 || type != 1 || count == 0) throw new InvalidDataException("Invalid ICO header");

    byte[] group = new byte[6 + count * 14];
    Array.Copy(ico, 0, group, 0, 6);

    IntPtr h = BeginUpdateResourceW(exePath, false);
    if (h == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "BeginUpdateResourceW failed");

    bool ok = false;
    try {
      for (int i = 0; i < count; i++) {
        int srcOff = 6 + i * 16;
        int dstOff = 6 + i * 14;
        uint bytesInRes = BitConverter.ToUInt32(ico, srcOff + 8);
        uint imageOffset = BitConverter.ToUInt32(ico, srcOff + 12);
        byte[] iconBytes = new byte[bytesInRes];
        Array.Copy(ico, (int)imageOffset, iconBytes, 0, (int)bytesInRes);

        ushort iconId = (ushort)(i + 1);
        Array.Copy(ico, srcOff, group, dstOff, 12);
        group[dstOff + 12] = (byte)(iconId & 0xFF);
        group[dstOff + 13] = (byte)((iconId >> 8) & 0xFF);

        if (!UpdateResourceW(h, RT_ICON, (IntPtr)iconId, LANG_EN_US, iconBytes, (uint)iconBytes.Length))
          throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "UpdateResourceW RT_ICON #" + iconId + " failed");
      }

      if (!UpdateResourceW(h, RT_GROUP_ICON, (IntPtr)1, LANG_EN_US, group, (uint)group.Length))
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "UpdateResourceW RT_GROUP_ICON #1 failed");

      ok = true;
    } finally {
      if (!EndUpdateResourceW(h, !ok) && ok)
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "EndUpdateResourceW failed");
    }
    return count;
  }
}
"@

$exeFull = (Resolve-Path $ExePath).Path
$icoFull = (Resolve-Path $IcoPath).Path
$count = [PeIconUpdater]::Apply($exeFull, $icoFull)
Write-Output ("ICON_APPLIED frames=" + $count + " exe=" + $exeFull)

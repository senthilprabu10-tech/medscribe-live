# MedScribe Live — Zero-Install Local Web Server + Windows WASAPI Audio Bridge
param(
  [int]$StartPort = 8765,
  [switch]$NoBrowser
)

$Root = [System.IO.Path]::GetFullPath((Split-Path -Parent $MyInvocation.MyCommand.Path))

$BridgeCode = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class MedScribeServer
{
    private static readonly Dictionary<string, string> MimeTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        { ".html", "text/html; charset=utf-8" },
        { ".htm",  "text/html; charset=utf-8" },
        { ".css",  "text/css; charset=utf-8" },
        { ".js",   "application/javascript; charset=utf-8" },
        { ".json", "application/json; charset=utf-8" },
        { ".svg",  "image/svg+xml" },
        { ".png",  "image/png" },
        { ".ico",  "image/x-icon" },
        { ".txt",  "text/plain; charset=utf-8" }
    };

    // ---------------- WASAPI COM Interop ----------------
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator {}

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionManager2
    {
        int GetAudioSessionControl(IntPtr AudioSessionGuid, int StreamFlags, out IntPtr SessionControl);
        int GetSimpleAudioVolume(IntPtr AudioSessionGuid, int StreamFlags, out IntPtr AudioVolume);
        int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionEnumerator
    {
        int GetCount(out int SessionCount);
        int GetSession(int SessionCount, out IAudioSessionControl Session);
    }

    [ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionControl
    {
        int GetState(out int pRetVal);
        int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    }

    [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionControl2
    {
        int GetState(out int pRetVal);
        int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
        int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
        int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
        int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
        int GetGroupingParam(out Guid pRetVal);
        int SetGroupingParam(ref Guid Override, ref Guid EventContext);
        int RegisterAudioSessionNotification(IntPtr NewNotifications);
        int UnregisterAudioSessionNotification(IntPtr NewNotifications);
        int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
        int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
        int GetProcessId(out uint pRetVal);
    }

    [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioMeterInformation
    {
        int GetPeakValue(out float pfPeak);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioClient
    {
        int Initialize(int ShareMode, int StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr AudioSessionGuid);
        int GetBufferSize(out uint pNumBufferFrames);
        int GetStreamLatency(out long phnsLatency);
        int GetCurrentPadding(out uint pNumPaddingFrames);
        int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
        int GetMixFormat(out IntPtr ppDeviceFormat);
        int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        int Start();
        int Stop();
        int Reset();
        int SetEventHandle(IntPtr eventHandle);
        int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioCaptureClient
    {
        int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
        int ReleaseBuffer(uint NumFramesRead);
        int GetNextPacketSize(out uint pNumFramesInNextPacket);
    }

    private sealed class AppInfo
    {
        public string Id;
        public string Label;
        public string ProcessName;
        public bool Running;
        public bool AudioActive;
        public float Peak;
        public int Priority;
    }

    private static string JsonEscape(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length + 8);
        foreach (char c in s)
        {
            switch (c)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\r': sb.Append("\\r"); break;
                case '\n': sb.Append("\\n"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 32) sb.AppendFormat("\\u{0:X4}", (int)c);
                    else sb.Append(c);
                    break;
            }
        }
        return sb.ToString();
    }

    private static void ClassifyProcess(string procName, out string appId, out string label, out int priority)
    {
        string p = (procName ?? "").ToLowerInvariant();
        if (p == "zoom" || p == "zoom.us" || p == "cpthost")
        {
            appId = "zoom"; label = "Zoom"; priority = 100; return;
        }
        if (p == "ms-teams" || p == "teams" || p == "msteams")
        {
            appId = "teams"; label = "Microsoft Teams"; priority = 95; return;
        }
        if (p == "vsee" || p == "vseemessenger" || p == "vseeclinic" || p == "vseehelper")
        {
            appId = "vsee"; label = "VSee"; priority = 90; return;
        }
        if (p == "chrome")
        {
            appId = "chrome"; label = "Google Chrome"; priority = 80; return;
        }
        if (p == "msedge")
        {
            appId = "edge"; label = "Microsoft Edge"; priority = 70; return;
        }
        appId = "other"; label = procName; priority = 10;
    }

    private static string GetSessionsJson()
    {
        var apps = new Dictionary<string, AppInfo>(StringComparer.OrdinalIgnoreCase);
        bool wasapiOk = false;
        string wasapiError = "";

        // 1. Check running target processes first so even idle apps are known
        try
        {
            foreach (var proc in Process.GetProcesses())
            {
                try
                {
                    string id, label;
                    int prio;
                    ClassifyProcess(proc.ProcessName, out id, out label, out prio);
                    if (id == "other") continue;
                    AppInfo info;
                    if (!apps.TryGetValue(id, out info))
                    {
                        info = new AppInfo { Id = id, Label = label, ProcessName = proc.ProcessName, Running = true, Priority = prio };
                        apps[id] = info;
                    }
                }
                catch { }
                finally { proc.Dispose(); }
            }
        }
        catch { }

        // 2. Query WASAPI active audio sessions & peak levels
        try
        {
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            IMMDevice device;
            Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out device));
            Guid iidMgr = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
            object mgrObj;
            Marshal.ThrowExceptionForHR(device.Activate(ref iidMgr, 23, IntPtr.Zero, out mgrObj));
            var mgr = (IAudioSessionManager2)mgrObj;
            IAudioSessionEnumerator sessionEnum;
            Marshal.ThrowExceptionForHR(mgr.GetSessionEnumerator(out sessionEnum));
            int count;
            Marshal.ThrowExceptionForHR(sessionEnum.GetCount(out count));
            wasapiOk = true;

            for (int i = 0; i < count; i++)
            {
                IAudioSessionControl ctrl = null;
                try
                {
                    if (sessionEnum.GetSession(i, out ctrl) != 0 || ctrl == null) continue;
                    int state = 0;
                    ctrl.GetState(out state); // 1 = AudioSessionStateActive
                    uint pid = 0;
                    var ctrl2 = ctrl as IAudioSessionControl2;
                    if (ctrl2 != null) ctrl2.GetProcessId(out pid);
                    float peak = 0f;
                    var meter = ctrl as IAudioMeterInformation;
                    if (meter != null) meter.GetPeakValue(out peak);

                    if (pid == 0) continue;
                    string procName = "";
                    try
                    {
                        using (var p = Process.GetProcessById((int)pid))
                        {
                            procName = p.ProcessName;
                        }
                    }
                    catch { continue; }

                    string id, label;
                    int prio;
                    ClassifyProcess(procName, out id, out label, out prio);
                    bool isActive = (state == 1) || (peak > 0.001f);

                    if (id == "other" && !isActive) continue;

                    string key = id == "other" ? ("other:" + procName.ToLowerInvariant()) : id;
                    AppInfo info;
                    if (!apps.TryGetValue(key, out info))
                    {
                        info = new AppInfo { Id = id, Label = label, ProcessName = procName, Running = true, Priority = prio };
                        apps[key] = info;
                    }
                    if (isActive) info.AudioActive = true;
                    if (peak > info.Peak) info.Peak = peak;
                }
                catch { }
            }
        }
        catch (Exception ex)
        {
            wasapiOk = false;
            wasapiError = ex.Message;
        }

        // Choose recommended app (active audio first, then highest priority)
        AppInfo recommended = null;
        var list = new List<AppInfo>(apps.Values);
        list.Sort((a, b) =>
        {
            int actCmp = b.AudioActive.CompareTo(a.AudioActive);
            if (actCmp != 0) return actCmp;
            int peakCmp = b.Peak.CompareTo(a.Peak);
            if (peakCmp != 0) return peakCmp;
            return b.Priority.CompareTo(a.Priority);
        });
        if (list.Count > 0) recommended = list[0];

        var sb = new StringBuilder();
        sb.Append("{");
        sb.AppendFormat("\"ok\":true,\"wasapiAvailable\":{0},", wasapiOk ? "true" : "false");
        if (!wasapiOk && !string.IsNullOrEmpty(wasapiError))
        {
            sb.AppendFormat("\"wasapiError\":\"{0}\",", JsonEscape(wasapiError));
        }
        sb.Append("\"apps\":[");
        for (int i = 0; i < list.Count; i++)
        {
            var a = list[i];
            if (i > 0) sb.Append(",");
            sb.AppendFormat(
                System.Globalization.CultureInfo.InvariantCulture,
                "{{\"id\":\"{0}\",\"label\":\"{1}\",\"processName\":\"{2}\",\"running\":{3},\"audioActive\":{4},\"peak\":{5:F4}}}",
                JsonEscape(a.Id), JsonEscape(a.Label), JsonEscape(a.ProcessName),
                a.Running ? "true" : "false", a.AudioActive ? "true" : "false", a.Peak
            );
        }
        sb.Append("],\"recommended\":");
        if (recommended != null)
        {
            sb.AppendFormat(
                "\"{0}\"",
                JsonEscape(recommended.Label)
            );
            sb.AppendFormat(
                ",\"recommendedId\":\"{0}\",\"recommendedActive\":{1}",
                JsonEscape(recommended.Id),
                recommended.AudioActive ? "true" : "false"
            );
        }
        else
        {
            sb.Append("null,\"recommendedId\":null,\"recommendedActive\":false");
        }
        sb.Append("}");
        return sb.ToString();
    }

    private static void StreamWasapiLoopback(NetworkStream netStream)
    {
        IntPtr mixFormatPtr = IntPtr.Zero;
        IAudioClient audioClient = null;
        IAudioCaptureClient captureClient = null;
        bool started = false;

        try
        {
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            IMMDevice device;
            Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out device));

            Guid iidAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
            object clientObj;
            Marshal.ThrowExceptionForHR(device.Activate(ref iidAudioClient, 23, IntPtr.Zero, out clientObj));
            audioClient = (IAudioClient)clientObj;

            Marshal.ThrowExceptionForHR(audioClient.GetMixFormat(out mixFormatPtr));
            ushort formatTag = (ushort)Marshal.ReadInt16(mixFormatPtr, 0);
            ushort channels = (ushort)Marshal.ReadInt16(mixFormatPtr, 2);
            int sampleRate = Marshal.ReadInt32(mixFormatPtr, 4);
            ushort blockAlign = (ushort)Marshal.ReadInt16(mixFormatPtr, 12);
            ushort bitsPerSample = (ushort)Marshal.ReadInt16(mixFormatPtr, 14);

            bool isFloat = (formatTag == 3);
            if (formatTag == 0xFFFE) // WAVE_FORMAT_EXTENSIBLE
            {
                byte[] subBytes = new byte[16];
                Marshal.Copy(IntPtr.Add(mixFormatPtr, 24), subBytes, 0, 16);
                Guid sub = new Guid(subBytes);
                if (sub == new Guid("00000003-0000-0010-8000-00aa00389b71")) isFloat = true;
            }

            // Initialize shared loopback mode (AUDCLNT_SHAREMODE_SHARED=0, AUDCLNT_STREAMFLAGS_LOOPBACK=0x00020000)
            long hnsDuration = 1000000; // 100 ms buffer
            Marshal.ThrowExceptionForHR(audioClient.Initialize(0, 0x00020000, hnsDuration, 0, mixFormatPtr, IntPtr.Zero));

            Guid iidCapture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
            object capObj;
            Marshal.ThrowExceptionForHR(audioClient.GetService(ref iidCapture, out capObj));
            captureClient = (IAudioCaptureClient)capObj;

            // Send HTTP streaming headers
            string hdr =
                "HTTP/1.1 200 OK\r\n" +
                "Content-Type: application/octet-stream\r\n" +
                "Cache-Control: no-cache\r\n" +
                "X-Audio-Format: pcm_s16le_16000_1\r\n" +
                "Connection: close\r\n\r\n";
            byte[] hdrBytes = Encoding.ASCII.GetBytes(hdr);
            netStream.Write(hdrBytes, 0, hdrBytes.Length);
            netStream.Flush();

            Marshal.ThrowExceptionForHR(audioClient.Start());
            started = true;

            const int targetRate = 16000;
            double step = (double)sampleRate / targetRate;
            double phase = 0.0;
            float prevSample = 0f;
            bool hasPrev = false;

            byte[] silence20ms = new byte[320 * 2]; // 20ms @ 16kHz Int16
            var monoList = new List<float>(4096);
            int idleTicks = 0;

            while (true)
            {
                uint packetFrames = 0;
                int hr = captureClient.GetNextPacketSize(out packetFrames);
                if (hr < 0) break;

                if (packetFrames == 0)
                {
                    Thread.Sleep(10);
                    idleTicks++;
                    // Keep stream clocked smoothly with silence when Windows has no audio output
                    if (idleTicks >= 2)
                    {
                        idleTicks = 0;
                        netStream.Write(silence20ms, 0, silence20ms.Length);
                    }
                    continue;
                }

                idleTicks = 0;
                while (packetFrames > 0)
                {
                    IntPtr dataPtr;
                    uint numFrames;
                    uint flags;
                    ulong devPos, qpcPos;
                    hr = captureClient.GetBuffer(out dataPtr, out numFrames, out flags, out devPos, out qpcPos);
                    if (hr < 0) break;

                    try
                    {
                        if (numFrames > 0)
                        {
                            bool isSilent = (flags & 0x2) != 0;
                            monoList.Clear();
                            if (isSilent)
                            {
                                for (uint f = 0; f < numFrames; f++) monoList.Add(0f);
                            }
                            else
                            {
                                int byteCount = (int)numFrames * blockAlign;
                                byte[] raw = new byte[byteCount];
                                Marshal.Copy(dataPtr, raw, 0, byteCount);

                                for (int f = 0; f < (int)numFrames; f++)
                                {
                                    float sum = 0f;
                                    int frameOffset = f * blockAlign;
                                    for (int ch = 0; ch < channels; ch++)
                                    {
                                        float s = 0f;
                                        if (isFloat && bitsPerSample == 32)
                                        {
                                            s = BitConverter.ToSingle(raw, frameOffset + ch * 4);
                                        }
                                        else if (!isFloat && bitsPerSample == 16)
                                        {
                                            s = BitConverter.ToInt16(raw, frameOffset + ch * 2) / 32768f;
                                        }
                                        else if (!isFloat && bitsPerSample == 32)
                                        {
                                            s = BitConverter.ToInt32(raw, frameOffset + ch * 4) / 2147483648f;
                                        }
                                        sum += s;
                                    }
                                    monoList.Add(channels > 0 ? (sum / channels) : 0f);
                                }
                            }

                            // Resample monoList -> 16kHz Int16 PCM
                            int inCount = monoList.Count;
                            if (inCount > 0)
                            {
                                var outBytes = new List<byte>((int)(inCount / step + 4) * 2);
                                while (phase < inCount)
                                {
                                    int idx0 = (int)Math.Floor(phase);
                                    double frac = phase - idx0;
                                    float s0 = idx0 < 0 ? (hasPrev ? prevSample : monoList[0]) : monoList[idx0];
                                    float s1 = (idx0 + 1 < inCount) ? monoList[idx0 + 1] : s0;
                                    float interp = (float)(s0 + (s1 - s0) * frac);
                                    if (interp > 1f) interp = 1f;
                                    else if (interp < -1f) interp = -1f;
                                    short pcm = (short)(interp < 0 ? interp * 32768f : interp * 32767f);
                                    outBytes.Add((byte)(pcm & 0xFF));
                                    outBytes.Add((byte)((pcm >> 8) & 0xFF));
                                    phase += step;
                                }
                                phase -= inCount;
                                prevSample = monoList[inCount - 1];
                                hasPrev = true;

                                if (outBytes.Count > 0)
                                {
                                    byte[] buf = outBytes.ToArray();
                                    netStream.Write(buf, 0, buf.Length);
                                }
                            }
                        }
                    }
                    finally
                    {
                        captureClient.ReleaseBuffer(numFrames);
                    }

                    hr = captureClient.GetNextPacketSize(out packetFrames);
                    if (hr < 0) break;
                }
            }
        }
        catch (Exception ex)
        {
            // If headers haven't been sent yet, send a 500 JSON error
            try
            {
                if (!started)
                {
                    byte[] body = Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}");
                    SendResponse(netStream, 500, "Internal Server Error", "application/json; charset=utf-8", body);
                }
            }
            catch { }
        }
        finally
        {
            if (started && audioClient != null)
            {
                try { audioClient.Stop(); } catch { }
            }
            if (mixFormatPtr != IntPtr.Zero)
            {
                try { Marshal.FreeCoTaskMem(mixFormatPtr); } catch { }
            }
        }
    }

    private static void SendResponse(NetworkStream stream, int code, string statusText, string contentType, byte[] body)
    {
        string hdr = "HTTP/1.1 " + code + " " + statusText + "\r\n" +
                     "Content-Type: " + contentType + "\r\n" +
                     "Content-Length: " + body.Length + "\r\n" +
                     "Cache-Control: no-cache\r\n" +
                     "Connection: close\r\n\r\n";
        byte[] hdrBytes = Encoding.ASCII.GetBytes(hdr);
        stream.Write(hdrBytes, 0, hdrBytes.Length);
        if (body.Length > 0) stream.Write(body, 0, body.Length);
        stream.Flush();
    }

    private static void HandleClient(TcpClient client, string root)
    {
        try
        {
            client.ReceiveTimeout = 3000;
            client.SendTimeout = 5000;
            using (NetworkStream stream = client.GetStream())
            {
                byte[] buf = new byte[8192];
                int read = stream.Read(buf, 0, buf.Length);
                if (read <= 0) return;

                string reqText = Encoding.ASCII.GetString(buf, 0, read);
                int crlf = reqText.IndexOf("\r\n", StringComparison.Ordinal);
                string firstLine = crlf >= 0 ? reqText.Substring(0, crlf) : reqText;
                string[] parts = firstLine.Split(' ');
                if (parts.Length < 2) return;

                string rawUrl = parts[1].Split('?')[0];
                string reqPath = Uri.UnescapeDataString(rawUrl);

                if (reqPath.Equals("/api/audio/sessions", StringComparison.OrdinalIgnoreCase))
                {
                    byte[] body = Encoding.UTF8.GetBytes(GetSessionsJson());
                    SendResponse(stream, 200, "OK", "application/json; charset=utf-8", body);
                    return;
                }

                if (reqPath.Equals("/api/audio/stream", StringComparison.OrdinalIgnoreCase))
                {
                    client.SendTimeout = 0; // Long-lived audio stream
                    StreamWasapiLoopback(stream);
                    return;
                }

                if (string.IsNullOrWhiteSpace(reqPath) || reqPath == "/")
                {
                    reqPath = "/index.html";
                }

                string safeRel = reqPath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
                string fullPath = Path.GetFullPath(Path.Combine(root, safeRel));

                if (!fullPath.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                {
                    SendResponse(stream, 403, "Forbidden", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Forbidden"));
                }
                else if (File.Exists(fullPath))
                {
                    string ext = Path.GetExtension(fullPath).ToLowerInvariant();
                    string contentType;
                    if (!MimeTypes.TryGetValue(ext, out contentType)) contentType = "application/octet-stream";
                    byte[] bytes = File.ReadAllBytes(fullPath);
                    SendResponse(stream, 200, "OK", contentType, bytes);
                }
                else
                {
                    SendResponse(stream, 404, "Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not Found"));
                }
            }
        }
        catch
        {
            // Ignore aborted client connections
        }
        finally
        {
            try { client.Close(); } catch { }
        }
    }

    public static void Run(TcpListener listener, string root)
    {
        try
        {
            while (true)
            {
                TcpClient client = listener.AcceptTcpClient();
                ThreadPool.QueueUserWorkItem(_ => HandleClient(client, root));
            }
        }
        finally
        {
            try { listener.Stop(); } catch { }
        }
    }
}
'@

Add-Type -TypeDefinition $BridgeCode

$Listener = $null
$Port = $StartPort
$Loopback = [System.Net.IPAddress]::Loopback

for ($i = 0; $i -lt 15; $i++) {
  $Candidate = $StartPort + $i
  $Try = New-Object System.Net.Sockets.TcpListener($Loopback, $Candidate)
  try {
    $Try.Start()
    $Listener = $Try
    $Port = $Candidate
    break
  } catch {
    try { $Try.Stop() } catch {}
  }
}

if (-not $Listener) {
  Write-Host "Could not open a local port between $StartPort and $($StartPort + 14)." -ForegroundColor Red
  Read-Host "Press Enter to exit"
  exit 1
}

$Url = "http://127.0.0.1:$Port/"
Write-Host ""
Write-Host "  ======================================================" -ForegroundColor DarkCyan
Write-Host "   MedScribe Live is running locally!" -ForegroundColor Cyan
Write-Host "   Address: $Url" -ForegroundColor Green
Write-Host "   Auto System Audio Bridge: Ready (Zoom, Teams, VSee, Chrome)" -ForegroundColor Yellow
Write-Host "   Keep this window open while using MedScribe Live." -ForegroundColor Gray
Write-Host "   Close this window when you finish for the day." -ForegroundColor Gray
Write-Host "  ======================================================" -ForegroundColor DarkCyan
Write-Host ""

if (-not $NoBrowser) {
  $Chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"
  $Edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
  if (Test-Path $Chrome) {
    Start-Process $Chrome -ArgumentList $Url
  } elseif (Test-Path $Edge) {
    Start-Process $Edge -ArgumentList $Url
  } else {
    Start-Process $Url
  }
}

[MedScribeServer]::Run($Listener, $Root)

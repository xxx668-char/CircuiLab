# Local RX-only telemetry transport. No enumeration, DTR pulses, write,
# handshake, auto-reconnect, serial echo or shell commands from the device.
param(
  [Parameter(Mandatory=$true)]
  [ValidatePattern('^COM(?:[1-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[0-6])$')]
  [string]$PortName,
  [Parameter(Mandatory=$true)]
  [ValidateSet(9600,19200,38400,57600,115200,230400,460800,921600)]
  [int]$BaudRate
)
$ErrorActionPreference = 'Stop'
$port = [System.IO.Ports.SerialPort]::new($PortName,$BaudRate,[System.IO.Ports.Parity]::None,8,[System.IO.Ports.StopBits]::One)
$port.DtrEnable = $false
$port.RtsEnable = $false
$port.Handshake = [System.IO.Ports.Handshake]::None
$port.ReadTimeout = 250
$port.ReadBufferSize = 65536
$bytes = [byte[]]::new(8192)
$output = [Console]::OpenStandardOutput()
try {
    $port.Open()
    [Console]::Error.WriteLine('READY')
    while ($port.IsOpen) {
        try {
            $size = $port.Read($bytes,0,$bytes.Length)
            if ($size -gt 0) {
                $output.Write($bytes,0,$size)
                $output.Flush()
            }
        } catch [System.TimeoutException] {}
    }
} finally {
    if ($port.IsOpen) { $port.Close() }
    $port.Dispose()
}

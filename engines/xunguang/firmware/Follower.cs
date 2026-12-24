// In-process GPIO bridge for Renode 1.17.1. All timestamps are virtual nanoseconds.
// The host listens once on loopback. The emulator cannot be controlled remotely.
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Collections.Generic;
using Antmicro.Renode.Core;
using Antmicro.Renode.Time;
using Antmicro.Renode.Peripherals.GPIOPort;

namespace Antmicro.Renode
{
    public static class Follower
    {
        public static void XgFollow(this Emulation emulation)
        {
            var m = emulation["xg"];
            var inputs = (STM32_GPIOPort)m["sysbus.gpioPortD"];
            var outputs = (STM32_GPIOPort)m["sysbus.gpioPortB"];
            var pins = new[] {0, 1, 2, 3, 6};
            var edges = new List<ulong>(64);
            Func<ulong> now = () => m.ElapsedVirtualTime.TimeElapsed.TotalNanoseconds;
            foreach(int p in new[] {0, 1})
            {
                int channel = p;
                ((GPIO)outputs.Connections[p]).AddStateChangedHook(
                    high => edges.Add((now() << 2) | ((ulong)channel << 1) | (high ? 1UL : 0UL)));
            }
            using(var socket = new TcpClient())
            {
                socket.NoDelay = true;
                socket.Connect(IPAddress.Loopback, int.Parse(Environment.GetEnvironmentVariable("XG_PORT")));
                using(var stream = socket.GetStream())
                using(var w = new BinaryWriter(stream))
                {
                    w.Write(System.Text.Encoding.ASCII.GetBytes(Environment.GetEnvironmentVariable("XG_TOKEN")));
                    w.Flush();
                    bool init = true;
                    while(true)
                    {
                        int mask = stream.ReadByte();
                        if(mask < 0 || mask > 32) return;
                        if(mask == 32)
                        {
                            // Flush control history through ten consecutive loss samples.
                            // The emulation clock is monotone across runs.
                            foreach(int p in pins) inputs.OnGPIO(p, true);
                            emulation.RunFor(TimeInterval.FromTicks(120000000UL));
                            w.Write((byte)32);
                            w.Flush();
                            continue;
                        }
                        for(int i = 0; i < pins.Length; ++i)
                            inputs.OnGPIO(pins[i], (mask & (1 << i)) == 0);
                        if(init)
                        {
                            // Align to 0.5 ms before the first SysTick sensor sample.
                            emulation.RunFor(TimeInterval.FromTicks(9500000UL));
                            init = false;
                        }
                        edges.Clear();
                        ulong start = now();
                        int initial = (outputs.Connections[0].IsSet ? 1 : 0)
                                    | (outputs.Connections[1].IsSet ? 2 : 0);
                        emulation.RunFor(TimeInterval.FromTicks(10000000UL));
                        int direction = 0;
                        for(int i = 0; i < 4; ++i)
                            if(inputs.Connections[8+i].IsSet) direction |= 1 << i;
                        w.Write(start);
                        w.Write(now());
                        w.Write((byte)initial);
                        w.Write((byte)direction);
                        w.Write((ushort)edges.Count);
                        foreach(ulong item in edges) w.Write(item);
                        w.Flush();
                    }
                }
            }
        }
    }
}

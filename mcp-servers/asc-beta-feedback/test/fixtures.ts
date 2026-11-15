import { generateKeyPairSync } from "node:crypto";

export const { privateKey: TEST_PRIVATE_KEY, publicKey: TEST_PUBLIC_KEY } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

export function textCrash(opts: { addr?: string; line?: number } = {}): string {
  const addr = opts.addr ?? "0x0000000100f2c3a4";
  const line = opts.line ?? 42;
  return `Incident Identifier: 1234
Hardware Model:      iPhone15,2
Process:             DemoApp [4242]
Identifier:          com.example.demo
Version:             1.2 (45)

Exception Type:  EXC_BAD_ACCESS (SIGSEGV)
Exception Subtype: KERN_INVALID_ADDRESS at 0x0000000000000010
Exception Codes: 0x0000000000000001, 0x0000000000000010
Termination Reason: SIGNAL 11 Segmentation fault: 11
Triggered by Thread:  0

Thread 0 name:   Dispatch queue: com.apple.main-thread
Thread 0 Crashed:
0   DemoApp                       \t${addr} ProfileViewModel.load() + 120 (ProfileViewModel.swift:${line})
1   DemoApp                       \t0x0000000100f2b000 ProfileView.body.getter + 64 (ProfileView.swift:18)
2   SwiftUI                       \t0x00000001a0000000 0x1a0000000 + 1234
3   DemoApp                       \t0x0000000100f20000 DemoApp.main() + 20 (DemoApp.swift:5)

Thread 1:
0   libsystem_kernel.dylib        \t0x00000001e0000000 __workq_kernreturn + 8
`;
}

export const NSEXCEPTION_CRASH = `Process:             DemoApp [1]
Exception Type:  EXC_CRASH (SIGABRT)
Triggered by Thread:  0

Last Exception Backtrace:
0   CoreFoundation                \t0x1a1 __exceptionPreprocess + 164
1   libobjc.A.dylib               \t0x1a2 objc_exception_throw + 60
2   DemoApp                       \t0x1a3 CartStore.remove(at:) + 300 (CartStore.swift:88)

Thread 0 Crashed:
0   libsystem_kernel.dylib        \t0x1b1 __pthread_kill + 8
1   libsystem_c.dylib             \t0x1b2 abort + 180
`;

export const IPS_CRASH = `{"app_name":"DemoApp","bug_type":"309","app_version":"1.2"}
${JSON.stringify({
  procName: "DemoApp",
  exception: { type: "EXC_BREAKPOINT", signal: "SIGTRAP", codes: "0x1, 0x1" },
  termination: { namespace: "SIGNAL", indicator: "Trace/BPT trap: 5" },
  faultingThread: 0,
  usedImages: [{ name: "DemoApp" }, { name: "libswiftCore.dylib" }],
  threads: [
    {
      triggered: true,
      frames: [
        { imageIndex: 1, imageOffset: 100, symbol: "_assertionFailure(_:_:file:line:flags:)" },
        { imageIndex: 0, imageOffset: 2000, symbol: "SettingsView.save()", sourceFile: "SettingsView.swift", sourceLine: 77 },
        { imageIndex: 0, imageOffset: 3000 },
      ],
    },
  ],
})}`;

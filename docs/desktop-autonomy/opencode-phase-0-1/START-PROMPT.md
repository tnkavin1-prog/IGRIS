Use NVIDIA Nemotron 3.5 Super VL in local OpenCode to implement IGRIS phases 0 through 8 in order. Work in E:\IGRIS with OpenCode’s built-in file and terminal tools, without MCP. Read these four files in full before editing:

E:\IGRIS\AGENTS.md
E:\IGRIS\docs\desktop-autonomy\AGENTS.md
E:\IGRIS\docs\desktop-autonomy\IMPLEMENTATION-PLAN.md
E:\IGRIS\docs\desktop-autonomy\opencode-phase-0-1\AGENTS.md

I am watching a movie on the host laptop. Start with quiet local work. Run eligible live GUI tests autonomously in an already-authorized separate Windows guest using its own signed-in desktop, real HUD, native observer and guest-local audio. Keep its console, input and audio off my screen and speakers. Require E-backed VM storage for a local guest. If zero host C writes are mandatory, use a separate Windows machine. If no suitable guest is ready, checkpoint the exact prerequisite; obtain permission before installing or provisioning anything. Keep guest results and laptop-specific evidence separate. Wait for “Desktop is free” only for a required test that actually needs my host desktop.

For every phase, use the real floating HUD and verify the actual result before advancing. For phase 0, record the live baseline even if Chrome fails to open. For phase 1, test “Hey, open Chrome” through the HUD using the full cold, warm and minimized trial matrix. For later phases, verify the requested actions and artifacts in their actual applications. Let IGRIS perform the actions and use an independent observation to check them.

After each PASS, continue directly to the next phase. Diagnose and retry recoverable failures. Keep an E-drive checkpoint with the current build, evidence and next step. Preserve existing work and ask only for essential user input or sensitive approvals. Finish after phase 8’s release checks pass, or report the exact blocker and last verified result. Begin phase 0 now.

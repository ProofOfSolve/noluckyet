GPU SWEEPER — HOW IT IS BUILT AND CHECKED

gen.mjs       writes the shader (shader.wgsl); with a path, also the browser copy:
                node gen.mjs ../../public/lib/gpu-shader.js
              The long tables are generated, not typed.
test.mjs      runs the shader on any WebGPU device (a software one works) and
              compares every answer with the @noble reference library:
                node test.mjs field   field arithmetic, 8,192 results incl. edge values
                node test.mjs keys    768 keys -> hash160, incl. puzzle 1's real address
                node test.mjs hash    a trivial job, then sha256 + ripemd160 alone
                node test.mjs walk    2,048 consecutive keys + a planted key
                node test.mjs speed   rough timing of every version on this device
engine-test.mjs  drives public/lib/engine.js exactly as the site will and checks
              every key against @noble directly: every batch size across bursts at
              both ends of the range, hidden keys at batch edges, the hand-over
              between bursts and the stretch's last key, the run loop, the rule that
              a match is only reported once the reference confirms it, stop /
              stays stopped / resume from the exact key, and the speed setting.
                node engine-test.mjs ../../public           (or: ... dropped)
pagetest.mjs  runs gpu-test.html's own script against the same device, also
              pretending to be a card that refuses big groups (refuse64), whose
              compiler crashes on the sweep (compilercrash), or that silently
              drops work (dropped). The page must fail loudly in the last two.
inline-size.mjs  how big the shader gets once a compiler copies every helper
              into place. Version 1 was 235,428 statements and crashed Apple's
              shader compiler; keep this number small.

Setup: npm install. On Linux without a graphics card, install
mesa-vulkan-drivers so WebGPU has a software device to run on.

Rule: nothing changes in the shader without these passing again, and
gpu-test.html passing on a real graphics card.

The engine (public/lib/engine.js) is what the site runs. It keeps each thread's
place on the graphics card between bursts of about 0.15 s, counts every key the
card reports doing and stops if that is ever short, and never reports a match
until the plain reference code has turned the key into the address itself.

STILL TO DO: choose the number of threads to suit each visitor's card, so one
burst stays short on slow machines too (a burst is at least one batch per
thread).

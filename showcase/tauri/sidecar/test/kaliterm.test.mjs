// The Kali window: paths, the script it runs, and which WSL distro counts as Kali. Run: npm test
import assert from 'node:assert/strict';
import { DONE, kaliDistro, kaliScript, wslPath } from '../kaliterm.mjs';

assert.equal(wslPath('C:\\Users\\karan\\Jarvis'), '/mnt/c/Users/karan/Jarvis');
assert.equal(wslPath('d:/work/x'), '/mnt/d/work/x');
assert.equal(wslPath('/home/kali'), '/home/kali', 'a Unix path is already one');
assert.equal(wslPath(''), '');

assert.equal(kaliDistro('Ubuntu\r\nkali-linux\r\n'), 'kali-linux');
assert.equal(kaliDistro('\0U\0b\0u\0n\0t\0u\0\r\0\n\0k\0a\0l\0i\0-l\0i\0n\0u\0x\0'), 'kali-linux', 'UTF-16 leftovers are dropped');
assert.equal(kaliDistro('Ubuntu\nDebian\n'), null, 'nothing named Kali');
assert.equal(kaliDistro(''), null);

const s = kaliScript('ls -la "my dir"', { cwd: 'C:\\Users\\karan', log: 'C:\\Temp\\out.log' });
assert.ok(s.startsWith("cd '/mnt/c/Users/karan' 2>/dev/null || cd ~"), 'starts in the folder asked for, else their home');
assert.ok(s.includes('ls -la "my dir"'), 'the command as it was given');
assert.ok(s.includes("tee -a '/mnt/c/Temp/out.log'"), 'its output also goes to the log the chat reads');
assert.ok(s.includes(DONE), 'and a marker says when it is over');
assert.ok(s.trimEnd().endsWith('exec bash -i'), 'the window stays open as their own Kali shell, not a dead prompt');
assert.ok(!/\r/.test(s), 'LF only: CRLF makes bash fail on /mnt/c');
assert.equal(kaliScript('pwd', { log: '/tmp/l' }).split('\n')[0], 'cd ~', 'no folder: their home');

// A quote in the folder name cannot break out of the script.
assert.ok(kaliScript('x', { cwd: "C:\\it's", log: 'C:\\l' }).includes("cd '/mnt/c/it'\\''s'"), 'quotes escaped');

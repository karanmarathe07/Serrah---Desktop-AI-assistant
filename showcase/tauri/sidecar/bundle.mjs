import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const gitBash = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe');
const shell = process.platform === 'win32' && existsSync(gitBash) ? gitBash : 'bash';
const result = spawnSync(shell, ['./bundle.sh'], {stdio:'inherit'});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

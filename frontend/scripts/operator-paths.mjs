// Path construction only. Never read credentials or start an operator tool here.
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

function below(directory, file) {
  if (!isAbsolute(directory) || !file || isAbsolute(file) || file.split(/[\\/]/).includes('..')) {
    throw new Error('Use an absolute directory and a relative file inside it.');
  }
  return join(directory, file);
}

export function homePath(file) {
  return below(homedir(), file);
}

// A mounted desktop is optional. Only public captures use this override.
export function capturePath(file) {
  return below(process.env.COVEX_CAPTURE_DESKTOP || homePath('Desktop'), file);
}

import { execFileSync } from 'node:child_process';

// Chrome Web Store packaging shells out to Info-ZIP. macOS ships both
// commands. Debian/Ubuntu: sudo apt-get install zip unzip.
function infoZipMissingMessage(cmd) {
  return (
    `CWS packaging needs the \`${cmd}\` command on PATH. Install Info-ZIP and retry. ` +
    'macOS includes zip and unzip. Debian/Ubuntu: sudo apt-get install zip unzip.'
  );
}

export function execInfoZip(cmd, args, options) {
  try {
    return execFileSync(cmd, args, options);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      const missing = new Error(infoZipMissingMessage(cmd), { cause: err });
      missing.code = 'ENOENT';
      throw missing;
    }
    throw err;
  }
}

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Import before anything from src: gives each test file its own home folder, so ~/.protools-mcp is never touched. */
export const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmcp-test-'));
process.env.USERPROFILE = home;
process.env.HOME = home;
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));

import { spawnSync } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { collectTests } from './check-e2e-skips.mjs';

const source = 'ci-artifact';
const destination = 'playwright-report';
const files = [
  ['playwright-discovery.pending.json', 'discovery.pending.json'],
  ['playwright-discovery.stderr.log', 'discovery.stderr.log'],
  ['playwright-discovery.status.json', 'discovery.status.json'],
];
const accepted = 'playwright-discovery.json';
const statusPath = join(source, 'playwright-discovery.status.json');

function validateDiscovery(bytes) {
  const report = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(report.errors) || report.errors.length !== 0) {
    throw new Error('Playwright discovery has errors or is missing its errors array.');
  }
  if (!Array.isArray(report.suites)) throw new Error('Playwright discovery is missing suites.');
  const tests = collectTests(report);
  if (tests.length === 0) throw new Error('Playwright discovery contained no tests.');
  return tests.length;
}

function collect(command) {
  if (command.length === 0) throw new Error('Expected a collection command after --.');
  mkdirSync(source, { recursive: true });
  for (const name of [...files.map(([name]) => name), accepted]) {
    rmSync(join(source, name), { force: true });
  }
  const status = { command, state: 'collecting', exitCode: null, signal: null };
  const save = () => writeFileSync(statusPath, `${JSON.stringify(status, null, 2)}\n`);
  save();
  const stdout = openSync(join(source, files[0][0]), 'w');
  const stderr = openSync(join(source, files[1][0]), 'w');
  let result;
  try {
    result = spawnSync(command[0], command.slice(1), { stdio: ['ignore', stdout, stderr] });
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  status.exitCode = result.status;
  status.signal = result.signal;
  if (result.error) {
    status.state = 'spawn-failed';
    status.error = {
      code: result.error.code,
      message: result.error.message,
      stack: result.error.stack,
    };
  } else if (result.signal !== null) {
    status.state = 'signaled';
  } else if (!Number.isInteger(result.status)) {
    status.state = 'execution-unavailable';
  } else if (result.status !== 0) {
    status.state = 'command-failed';
  } else {
    try {
      status.testCount = validateDiscovery(readFileSync(join(source, files[0][0])));
      copyFileSync(join(source, files[0][0]), join(source, accepted));
      status.state = 'accepted';
    } catch (error) {
      status.state = 'validation-failed';
      status.error = { message: error.message, stack: error.stack };
    }
  }
  save();
  if (status.state !== 'accepted') {
    console.error(`Playwright discovery ${status.state}: ${JSON.stringify(status)}`);
    return Number.isInteger(result.status) && result.status !== 0 ? result.status : 1;
  }
  console.log(`Collected ${status.testCount} configured browser tests.`);
  return 0;
}

function retain() {
  mkdirSync(destination, { recursive: true });
  for (const name of [
    ...files.map(([, name]) => name),
    'discovery.json',
    'discovery.retention-error.log',
  ]) {
    rmSync(join(destination, name), { force: true });
  }
  try {
    for (const [from, to] of files) {
      if (existsSync(join(source, from))) copyFileSync(join(source, from), join(destination, to));
    }
    // Missing files still fail, after every available raw diagnostic is retained.
    for (const [from] of files) readFileSync(join(source, from));
    const status = JSON.parse(readFileSync(statusPath, 'utf8'));
    if (status.state !== 'accepted' || status.exitCode !== 0 || status.signal !== null) {
      throw new Error(`Playwright discovery was not accepted: ${JSON.stringify(status)}`);
    }
    const bytes = readFileSync(join(source, accepted));
    const pending = readFileSync(join(source, files[0][0]));
    if (!bytes.equals(pending) || validateDiscovery(bytes) !== status.testCount) {
      throw new Error('Accepted discovery does not match the collected payload and test count.');
    }
    copyFileSync(join(source, accepted), join(destination, 'discovery.json'));
    return 0;
  } catch (error) {
    const diagnostic = `Playwright discovery retention failed: ${error.stack}\n`;
    writeFileSync(join(destination, 'discovery.retention-error.log'), diagnostic);
    console.error(diagnostic);
    return 1;
  }
}

const [mode, separator, ...command] = process.argv.slice(2);
if (mode === 'collect' && separator === '--') {
  process.exitCode = collect(command);
} else if (mode === 'retain' && separator === undefined) {
  process.exitCode = retain();
} else {
  throw new Error('Expected collect -- <command...> or retain.');
}

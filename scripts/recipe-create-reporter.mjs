import { Capture, repository, selectedProject } from './recipe-create-evidence.mjs';

/** Observation only: Playwright retains its original chunks and reporter fallback. */
export default class RecipeCreateReporter {
  constructor(options = {}) {
    this.root = options.root ?? repository;
  }

  printsToStdio() {
    return false;
  }

  observe(callback) {
    try {
      callback();
    } catch (error) {
      if (this.capture) this.capture.fault(error.code);
      else console.error('::warning::recipe-create-evidence:capture_failed');
    }
  }

  onConfigure(config) {
    this.observe(() => {
      this.capture = new Capture(this.root);
      selectedProject(config);
    });
  }

  onBegin() {
    this.observe(() => {
      if (!this.capture) throw new Error('capture unavailable');
    });
  }

  onStdErr(chunk, test, result) {
    this.observe(() => {
      if (!this.capture) throw new Error('capture unavailable');
      this.capture.stderr(chunk, test, result);
    });
  }

  onTestEnd(test, result) {
    this.observe(() => {
      if (!this.capture) throw new Error('capture unavailable');
      this.capture.testEnd(test, result);
    });
  }

  onEnd() {
    this.observe(() => {
      if (!this.capture) throw new Error('capture unavailable');
      this.capture.end();
    });
  }
}

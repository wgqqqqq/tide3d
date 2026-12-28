// Independent of the simulation clock. No game callbacks run on focus gain.
export class GameSession {
  #phase = 'loading';
  #events;
  #onChange;
  #blur = () => this.pause();
  #visibility = () => {
    if (this.#events.document.hidden) this.pause();
  };
  constructor({ events = globalThis.window, onChange } = {}) {
    this.#onChange = onChange;
    this.#events = events;
    events?.addEventListener('blur', this.#blur);
    events?.document?.addEventListener('visibilitychange', this.#visibility);
  }
  get phase() {
    return this.#phase;
  }
  get playing() {
    return this.#phase === 'playing';
  }

  #enter(next, allowed) {
    const from = this.#phase;
    if (!allowed.includes(from)) return false;
    this.#phase = next;
    this.#onChange?.(next, from);
    return true;
  }
  ready() {
    return this.#enter('menu', ['loading']);
  }
  start() {
    return this.#enter('playing', ['menu', 'finished']);
  }
  restart() {
    return this.#enter('playing', ['playing', 'paused', 'finished']);
  }
  pause() {
    return this.#enter('paused', ['playing']);
  }
  resume() {
    return this.#enter('playing', ['paused']);
  }
  finish() {
    return this.#enter('finished', ['playing']);
  }
  menu() {
    return this.#enter('menu', ['paused', 'playing', 'finished']);
  }
  dispose() {
    this.#events?.removeEventListener('blur', this.#blur);
    this.#events?.document?.removeEventListener('visibilitychange', this.#visibility);
    this.#events = this.#onChange = undefined;
    this.#phase = 'disposed';
  }
}

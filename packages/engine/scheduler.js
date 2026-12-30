// Shared by the fixed-step driver and the physics adapter. The rendering
// loop only supplies elapsed time; a render or an inspection never steps.
export const hz = 60;
export const cameraStep = Symbol('cameraStep');

function synchronous(value) {
  if (typeof value?.then !== 'function') return value;
  Promise.resolve(value).catch(() => {});
  throw TypeError('Expected a synchronous fixed step callback');
}

// A subscription has its own identity, even when two components use the same
// function. The cached list can be read for an entire tick. Removing a listener
// clears its slot immediately, including in a list already being dispatched.
class Phase {
  #listeners = new Set();
  #order;

  add(fn) {
    if (typeof fn !== 'function') throw TypeError('Expected a fixed step callback');
    const entry = { fn };
    this.#listeners.add(entry);
    this.#order = undefined;
    return () => {
      if (!this.#listeners.delete(entry)) return;
      entry.fn = null;
      this.#order = undefined;
    };
  }

  get order() {
    return (this.#order ??= [...this.#listeners]);
  }

  clear() {
    for (const entry of this.#listeners) entry.fn = null;
    this.#listeners.clear();
    this.#order = undefined;
  }
}

function run(order, step) {
  for (const { fn } of order) if (fn) synchronous(fn(step));
}

// The driver binds only the installed systems. In a game without physics,
// submit still marks a logical commit, and returns no event batch.
export class FixedStepScheduler {
  #driver;
  #tick = 0;
  #started = false;
  #running = false;
  #failed = false;
  #pending = 0;
  #due = 0;
  #logic = new Phase();
  #animation = new Phase();
  #afterPhysics = new Phase();
  #camera = new Phase();
  #afterStep = new Phase();

  constructor(driver) {
    this.#driver = driver;
  }

  get tick() {
    return this.#tick;
  }

  #live() {
    if (!this.#driver) throw Error('Scheduler disposed');
    if (this.#failed)
      throw Error('TIDE_STEP_FAILED: a step failed before commit. Create a new game.');
  }

  onTick(fn) {
    this.#live();
    return this.#logic.add(fn);
  }
  onAnimation(fn) {
    this.#live();
    return this.#animation.add(fn);
  }
  afterPhysics(fn) {
    this.#live();
    return this.#afterPhysics.add(fn);
  }
  [cameraStep](fn) {
    this.#live();
    return this.#camera.add(fn);
  }
  afterStep(fn) {
    this.#live();
    return this.#afterStep.add(fn);
  }

  start() {
    this.#live();
    if (this.#running) throw Error('Call start() outside callbacks');
    if (this.#started) return false;
    this.#running = true;
    try {
      synchronous(this.#driver.submit(0));
      // Never resubmit tick zero if a user's ready callback throws.
      this.#started = true;
      synchronous(this.#driver?.ready());
      return true;
    } finally {
      if (!this.#started) this.#failed = true;
      this.#running = false;
    }
  }

  // Stop catch-up after the current tick. A resume preserves tick identity.
  reset() {
    this.#pending = this.#due = 0;
  }

  dispose() {
    this.reset();
    this.#driver = undefined;
    this.#logic.clear();
    this.#animation.clear();
    this.#afterPhysics.clear();
    this.#camera.clear();
    this.#afterStep.clear();
  }

  advance(seconds, events) {
    this.#live();
    if (!Number.isFinite(seconds) || seconds < 0) throw RangeError('Expected elapsed seconds >= 0');
    if (!seconds) {
      if (events !== undefined) this.#driver.enqueue(this.#tick + 1, events);
      return 0;
    }
    return this.#advance(seconds, events);
  }

  step(events) {
    this.#live();
    this.#advance(undefined, events);
  }

  #advance(seconds, events) {
    if (!this.#started || this.#running)
      throw Error('Advance the simulation outside callbacks after start()');
    this.#running = true;
    try {
      if (events !== undefined) this.#driver.enqueue(this.#tick + 1, events);
      if (seconds === undefined) {
        this.#due = 1;
      } else {
        // Mirrors tide3d_world::FixedClock. Keep the f32 input, six-tick cap
        // and signed rounding residual, including at 50 Hz.
        this.#pending += Math.min(Math.fround(seconds) * hz, 6);
        this.#due = Math.floor(this.#pending + 1e-4);
        this.#pending -= this.#due;
      }
      let count = 0;
      while (this.#due > 0) {
        this.#due--;
        if (this.#run()) count++;
      }
      return count;
    } finally {
      this.#running = false;
      this.#due = 0;
    }
  }

  #run() {
    const tick = ++this.#tick;
    let committed = false;
    try {
      this.#driver.sync();
      synchronous(this.#driver?.consume(tick));
      // Input may replace the level for this tick. New listeners registered
      // in any later phase enter together on the next tick.
      const animation = this.#animation.order;
      const resolved = this.#afterPhysics.order;
      const cameras = this.#camera.order;
      const final = this.#afterStep.order;
      const step = Object.freeze({ tick, delta: 1 / hz });
      run(this.#logic.order, step);
      if (!this.#driver) return false;
      const batch = synchronous(this.#driver.submit(tick));
      committed = true;
      synchronous(this.#driver?.ready());
      synchronous(this.#driver?.dispatch(batch));
      if (animation.length) {
        try {
          run(animation, step);
        } finally {
          // Preserve a child's authoritative world pose if a parent moved.
          this.#driver?.sync();
        }
      }
      run(resolved, step);
      run(cameras, step);
      run(final, step);
      return true;
    } finally {
      if (!committed) {
        // Replaying partially consumed inputs and queued Rust commands is
        // unsafe. Fail closed and expose the last successful tick.
        this.#tick--;
        this.#failed = true;
      }
    }
  }
}

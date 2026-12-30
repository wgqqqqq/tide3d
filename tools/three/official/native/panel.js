// The runner invokes registered actions by label. No HTML panel is drawn.
export default class Stats {
  dom = document.createElement('div');
  update() {}
  begin() {}
  end() {}
}
// No inspector UI in the neutral, capture-only host.
export class Inspector {
  createParameters() {
    return new GUI();
  }
}
export const controls = new Map();
export class GUI {
  $children = document.createElement('div');
  close() {
    return this;
  }
  addFolder() {
    return new GUI();
  }
  open() {
    return this;
  }
  addColor(...args) {
    return this.add(...args);
  }
  add(object, key) {
    const control = {
      object,
      key,
      enabled: true,
      min() {
        return this;
      },
      max() {
        return this;
      },
      step() {
        return this;
      },
      info() {
        return this;
      },
      name() {
        return this;
      },
      onChange(callback) {
        this.change = callback;
        return this;
      },
      enable() {
        this.enabled = true;
        return this;
      },
      disable() {
        this.enabled = false;
        return this;
      },
      listen() {
        return this;
      },
    };
    controls.set(key, control);
    return control;
  }
}

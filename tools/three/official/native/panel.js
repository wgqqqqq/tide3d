// The runner invokes registered actions by label. No HTML panel is drawn.
export default class Stats {
  dom = document.createElement('div');
  update() {}
  begin() {}
  end() {}
}
export const controls = new Map();
export class GUI {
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
      step() {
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

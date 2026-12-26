const { TestEnvironment } = require(require("jest-expo/jest-preset").testEnvironment);
module.exports = class HttpEnvironment extends TestEnvironment {
  async setup() {
    await super.setup();
    this.global.labFetch = globalThis.fetch;
  }
};

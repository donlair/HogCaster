import { appHandler } from "../src/routes";

export default {
  async fetch(request: Request): Promise<Response> {
    return appHandler(request);
  }
};

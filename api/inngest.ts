import { handleInngestRequest } from "../src/inngest";

export default {
  async fetch(request: Request): Promise<Response> {
    return handleInngestRequest(request);
  }
};

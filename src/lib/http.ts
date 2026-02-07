export type Next = () => Promise<Response>;
export type Middleware = (request: Request, next: Next) => Promise<Response>;

export function compose(middlewares: Middleware[], handler: (request: Request) => Promise<Response>): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    let index = -1;

    const dispatch = async (i: number): Promise<Response> => {
      if (i <= index) {
        throw new Error("next() called multiple times");
      }
      index = i;

      const middleware = middlewares[i];
      if (!middleware) {
        return handler(request);
      }

      return middleware(request, () => dispatch(i + 1));
    };

    return dispatch(0);
  };
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) {
    headers.set("content-type", "application/json; charset=utf-8");
  }

  return new Response(JSON.stringify(data), {
    ...init,
    headers
  });
}

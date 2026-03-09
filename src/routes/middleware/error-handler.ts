import { json, type Middleware } from "../../lib/http";

export const errorHandlerMiddleware: Middleware = async (_request, next) => {
  try {
    return await next();
  } catch (error) {
    return json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: "Internal server error",
          details: String(error)
        }
      },
      { status: 500 }
    );
  }
};

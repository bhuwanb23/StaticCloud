import {
  apiErrorSchema,
  healthResponseSchema,
  type HealthResponse,
} from "@staticcloud/shared";

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export async function getReadiness(): Promise<HealthResponse> {
  const response = await fetch("/api/v1/health/ready", {
    headers: { accept: "application/json" },
  });
  const payload: unknown = await response.json();

  if (!response.ok) {
    const parsedError = apiErrorSchema.safeParse(payload);
    throw new ApiClientError(
      parsedError.success
        ? parsedError.data.error.message
        : "API request failed",
      response.status,
      parsedError.success ? parsedError.data.error.code : undefined,
    );
  }

  return healthResponseSchema.parse(payload);
}

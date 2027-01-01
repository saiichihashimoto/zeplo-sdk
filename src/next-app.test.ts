import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type { Mock, SpiedFunction } from "jest-mock";
import { NextRequest, NextResponse } from "next/server";

import { Queue } from "./next-app";

jest.mock<typeof import("uuid")>(
  "uuid",
  () =>
    ({
      v4: () => "foo",
    } as typeof import("uuid"))
);

describe("next-app", () => {
  const oldEnv = process.env;
  const startTime = Date.now();
  let fetchResponse: Response;
  let queueResponse: NextResponse | undefined;
  let fetchSpy: SpiedFunction<typeof global.fetch>;
  let handler: Mock<() => Promise<void>>;
  let later: Promise<void>;
  let queue: ReturnType<typeof Queue<any>>;

  beforeEach(() => {
    process.env = { ...oldEnv };

    handler = jest.fn(async () => {});

    later = Promise.resolve();

    fetchResponse = {
      json: async () => ({ id: "foo" }),
      status: 200,
      text: async () => "res.text",
    } as typeof fetchResponse;

    queueResponse = undefined;

    fetchSpy = jest
      .spyOn(global, "fetch")
      .mockImplementation(async (input, { body, method } = {}) => {
        if (method === "HEAD") {
          return new Response();
        }

        if (fetchResponse.status < 400) {
          later = (async () => {
            await new Promise((resolve) => {
              process.nextTick(resolve);
            });

            queueResponse = await queue({
              text: async () => body,
              headers: new Headers({
                "x-zeplo-id": "foo",
                "x-zeplo-start": "1970-01-01T00:32:50.000Z",
              }),
            } as NextRequest);
          })();
        }

        return fetchResponse;
      });

    jest.spyOn(console, "error").mockReturnValue(undefined);
  });

  afterEach(() => {
    process.env = oldEnv;
    jest.setSystemTime(startTime);
  });

  it("successfully calls endpoint eventually", async () => {
    queue = Queue("route", handler);

    await expect(queue.enqueue({ foo: "bar" })).resolves.toStrictEqual({
      id: "foo",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test",
      expect.objectContaining({
        body: '{"foo":"bar"}',
        method: "POST",
      })
    );

    expect(handler).not.toHaveBeenCalled();
    expect(queueResponse).toBeUndefined();

    jest.runAllTicks();
    await later;

    expect(handler).toHaveBeenCalledWith(
      { foo: "bar" },
      { jobId: "foo", start: new Date("1970-01-01T00:32:50.000Z") }
    );

    expect(queueResponse).toHaveProperty("status", 200);
    await expect(queueResponse?.text()).resolves.toBe('{"id":"foo"}');
  });

  it("rethrows enqueue error", async () => {
    queue = Queue("route", handler);

    fetchSpy.mockRejectedValue(new Error("Mock Error"));

    await expect(queue.enqueue({ foo: "bar" })).rejects.toThrow("Mock Error");

    jest.runAllTicks();
    await later;

    expect(handler).not.toHaveBeenCalled();
    expect(queueResponse).toBeUndefined();
  });

  it("throws error when zeplo 400s", async () => {
    queue = Queue("route", handler);

    fetchResponse = { ...fetchResponse, status: 400 };

    await expect(queue.enqueue({ foo: "bar" })).rejects.toThrow(
      'Unexpected response while trying to enqueue "{"foo":"bar"}" to https://zeplo.to/route: res.text'
    );

    jest.runAllTicks();
    await later;

    expect(handler).not.toHaveBeenCalled();
    expect(queueResponse).toBeUndefined();
  });

  it("returns a 500 on handler error", async () => {
    queue = Queue("route", handler);

    handler.mockRejectedValue(new Error("Mock Error"));

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    // eslint-disable-next-line no-console -- Catching console.error
    expect(console.error).toHaveBeenCalledWith(new Error("Mock Error"));
    expect(queueResponse).toHaveProperty("status", 500);
    await expect(queueResponse?.text()).resolves.toBe("Error: Mock Error");
  });

  it("includes token in fetch", async () => {
    queue = Queue("route", handler, { token: "foo" });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Zeplo-Token": "foo" }),
      })
    );
  });

  it("uses process.env.ZEPLO_TOKEN", async () => {
    process.env.ZEPLO_TOKEN = "bar";
    queue = Queue("route", handler);

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Zeplo-Token": "bar" }),
      })
    );
  });

  it("includes baseUrl in fetch", async () => {
    queue = Queue("route", handler, { baseUrl: "foo.com" });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/foo.com/route?_env=test",
      expect.anything()
    );
  });

  it("uses process.env.ZEPLO_BASE_URL", async () => {
    process.env.ZEPLO_BASE_URL = "bar.com";
    queue = Queue("route", handler);

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/bar.com/route?_env=test",
      expect.anything()
    );
  });

  it("includes apiUrl in fetch", async () => {
    queue = Queue("route", handler, { apiUrl: "https://foo.com" });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://foo.com/route?_env=test",
      expect.anything()
    );
  });

  it("uses process.env.ZEPLO_API_URL", async () => {
    process.env.ZEPLO_API_URL = "https://bar.com";
    queue = Queue("route", handler);

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://bar.com/route?_env=test",
      expect.anything()
    );
  });

  it("includes delay in fetch", async () => {
    queue = Queue("route", handler, { delay: 10 });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_delay=10",
      expect.anything()
    );
  });

  it("includes delay_until in fetch", async () => {
    queue = Queue("route", handler, {
      delay: new Date("1970-01-01T00:32:50.000Z"),
    });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_delay_until=1970000",
      expect.anything()
    );
  });

  it("can include delay in enqueue", async () => {
    queue = Queue("route", handler);

    await queue.enqueue({ foo: "bar" }, { delay: 10 });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_delay=10",
      expect.anything()
    );
  });

  it("includes retry in fetch", async () => {
    queue = Queue("route", handler, { retry: 3 });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_retry=3",
      expect.anything()
    );
  });

  it("can define retry as an object", async () => {
    queue = Queue("route", handler, { retry: { count: 3 } });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_retry=3",
      expect.anything()
    );
  });

  it('can define retry with backoff="immediate"', async () => {
    queue = Queue("route", handler, {
      retry: { count: 3, backoff: "immediate" },
    });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_retry=3%7Cimmediate",
      expect.anything()
    );
  });

  it("can define retry.backoff as an object", async () => {
    queue = Queue("route", handler, {
      retry: { count: 3, backoff: { approach: "immediate" } },
    });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_retry=3%7Cimmediate",
      expect.anything()
    );
  });

  it("can define retry.backoff.approach=fixed", async () => {
    queue = Queue("route", handler, {
      retry: { count: 3, backoff: { approach: "fixed", interval: 4 } },
    });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_retry=3%7Cfixed%7C4",
      expect.anything()
    );
  });

  it("can define retry.backoff.approach=exponential", async () => {
    queue = Queue("route", handler, {
      retry: { count: 3, backoff: { approach: "exponential", exponent: 4 } },
    });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_retry=3%7Cexponential%7C4",
      expect.anything()
    );
  });

  it("can include retry in enqueue", async () => {
    queue = Queue("route", handler);

    await queue.enqueue({ foo: "bar" }, { retry: 3 });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_retry=3",
      expect.anything()
    );
  });

  it("includes trace in fetch", async () => {
    queue = Queue("route", handler);

    await queue.enqueue({ foo: "bar" }, { trace: "foo" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://zeplo.to/route?_env=test&_trace=foo",
      expect.anything()
    );
  });

  it("changes apiUrl with mode=dev-server", async () => {
    queue = Queue("route", handler, { mode: "dev-server" });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      "http://localhost:4747",
      expect.objectContaining({ method: "HEAD" })
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:4747/route?_env=test",
      expect.anything()
    );
  });

  it("waits for the configured dev server before posting the job once", async () => {
    const apiUrl = "http://localhost:5050";
    const timeout = jest.spyOn(AbortSignal, "timeout");
    queue = Queue("route", handler, {
      apiUrl,
      headers: { "X-Custom": "job-only" },
      mode: "dev-server",
      token: "job-token",
    });
    fetchSpy
      .mockRejectedValueOnce(new TypeError("Connection refused"))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response());

    await Promise.all([
      expect(queue.enqueue({ foo: "bar" })).resolves.toStrictEqual({
        id: "foo",
      }),
      jest.advanceTimersByTimeAsync(500),
    ]);
    await later;

    const ping = {
      cache: "no-store",
      credentials: "omit",
      method: "HEAD",
      signal: expect.any(AbortSignal),
    };
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls).toStrictEqual([
      [apiUrl, ping],
      [apiUrl, ping],
      [apiUrl, ping],
      [
        `${apiUrl}/route?_env=test`,
        expect.objectContaining({
          headers: { "X-Custom": "job-only", "X-Zeplo-Token": "job-token" },
          method: "POST",
        }),
      ],
    ]);
  });

  it("does not post a job if the dev server never starts", async () => {
    const controller = new AbortController();
    const timeout = jest
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(controller.signal);
    queue = Queue("route", handler, { mode: "dev-server" });
    fetchSpy.mockRejectedValue(new TypeError("Connection refused"));

    const pending = queue.enqueue({ foo: "bar" });
    controller.abort(new Error("Timed out"));
    await expect(pending).rejects.toThrow("Timed out");

    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:4747",
      expect.objectContaining({ method: "HEAD" })
    );
  });

  it("does not post a job if the timeout expires between checks", async () => {
    const controller = new AbortController();
    jest.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    queue = Queue("route", handler, { mode: "dev-server" });
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 503 }));

    setTimeout(() => controller.abort(new Error("Timed out")), 100);
    await Promise.all([
      expect(queue.enqueue({ foo: "bar" })).rejects.toThrow("Timed out"),
      jest.advanceTimersByTimeAsync(250),
    ]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("does not retry a failed POST once the dev server is ready", async () => {
    queue = Queue("route", handler, { mode: "dev-server" });
    fetchSpy.mockImplementation(async (input, { method } = {}) => {
      if (method === "HEAD") {
        return new Response();
      }
      throw new TypeError("POST failed");
    });

    await expect(queue.enqueue({ foo: "bar" })).rejects.toThrow("POST failed");

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("removes apiUrl with mode=direct", async () => {
    queue = Queue("route", handler, { mode: "direct" });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      "/route?_env=test",
      expect.anything()
    );
  });

  it("calls queue inline instead of waiting with mode=direct", async () => {
    fetchSpy.mockImplementation(async (input, { body, headers = {} } = {}) => {
      queueResponse = await queue({
        text: async () => body,
        headers: new Headers({
          ...(!("X-Zeplo-Id" in headers)
            ? {}
            : { "x-zeplo-id": headers["X-Zeplo-Id"] }),
          ...(!("X-Zeplo-Start" in headers)
            ? {}
            : { "x-zeplo-start": headers["X-Zeplo-Start"] }),
        }),
      } as NextRequest);

      fetchResponse = queueResponse.clone();

      return fetchResponse;
    });

    queue = Queue("route", handler, { mode: "direct" });

    await expect(queue.enqueue({ foo: "bar" })).resolves.toStrictEqual({
      id: "foo-iow",
    });

    // Don't need these, it's already happened
    // jest.runAllTicks();
    // await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      "/route?_env=test",
      expect.anything()
    );

    expect(handler).toHaveBeenCalledWith(
      { foo: "bar" },
      { jobId: "foo-iow", start: new Date("2023-10-05T06:14:01.293Z") }
    );

    expect(queueResponse).toHaveProperty("status", 200);
    await expect(queueResponse?.text()).resolves.toBe('{"id":"foo-iow"}');
  });

  it("encrypts body with encryptionSecret", async () => {
    queue = Queue("route", handler, {
      encryptionSecret: "6dea028d912dccf28d5e546141e1c048",
    });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        body: expect.not.stringMatching('{"foo":"bar"}'),
      })
    );

    expect(handler).toHaveBeenCalledWith(
      { foo: "bar" },
      { jobId: "foo", start: new Date("1970-01-01T00:32:50.000Z") }
    );

    expect(queueResponse).toHaveProperty("status", 200);
    await expect(queueResponse?.text()).resolves.toBe('{"id":"foo"}');
  });

  it("uses serializer", async () => {
    queue = Queue("route", handler, {
      serializer: {
        stringify: (object) => JSON.stringify(object).toUpperCase(),
        parse: <T>(string: string) => JSON.parse(string.toLowerCase()) as T,
      },
    });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        body: '{"FOO":"BAR"}',
      })
    );

    expect(handler).toHaveBeenCalledWith(
      { foo: "bar" },
      { jobId: "foo", start: new Date("1970-01-01T00:32:50.000Z") }
    );

    expect(queueResponse).toHaveProperty("status", 200);
    await expect(queueResponse?.text()).resolves.toBe('{"id":"foo"}');
  });

  it("uses schema", async () => {
    queue = Queue("route", handler, {
      schema: {
        parse: (data: unknown) => {
          if (!data || typeof data !== "object" || !("bar" in data)) {
            throw new Error("Mock Error");
          }

          return data;
        },
      },
    });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        body: '{"foo":"bar"}',
      })
    );

    expect(handler).not.toHaveBeenCalled();

    // eslint-disable-next-line no-console -- Catching console.error
    expect(console.error).toHaveBeenCalledWith(new Error("Mock Error"));
    expect(queueResponse).toHaveProperty("status", 500);
    await expect(queueResponse?.text()).resolves.toBe("Error: Mock Error");
  });

  it("uses headers", async () => {
    queue = Queue("route", handler, { headers: { hello: "world" } });

    await queue.enqueue({ foo: "bar" });

    jest.runAllTicks();
    await later;

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        headers: expect.objectContaining({ hello: "world" }),
      })
    );
  });
});

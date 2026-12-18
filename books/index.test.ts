import { Context, HttpRequest } from "@azure/functions";
import axios from "axios";
import BloomParseServer, { Book, User } from "../common/BloomParseServer";
import books from "./index";

// Runs the books function with the Parse server's network calls replaced, and checks whose
// email addresses its responses show.
describe("uploader emails in books responses", () => {
  const me = "me@example.com";
  const myId = "myUserId00";
  const myBook = {
    objectId: "mybook0000",
    uploader: { objectId: myId, username: me },
  } as unknown as Book;
  const otherBook = {
    objectId: "otherbook0",
    uploader: { objectId: "otherUser0", username: "other.person@example.org" },
  } as unknown as Book;

  let getBooks: jest.SpyInstance;
  let parseGet: jest.SpyInstance;
  let loginFails: boolean;
  let tokenCount = 0;
  let validToken: string;

  beforeEach(() => {
    jest.restoreAllMocks();
    // The function remembers valid tokens, so each test gets its own.
    validToken = `valid-token-${++tokenCount}`;
    getBooks = jest
      .spyOn(BloomParseServer.prototype, "getBooks")
      .mockResolvedValue({ books: [myBook, otherBook], count: undefined });
    jest
      .spyOn(BloomParseServer.prototype, "getBookByDatabaseId")
      .mockImplementation(async (id) =>
        [myBook, otherBook].find((b) => b.objectId === id)
      );
    loginFails = false;
    // The Parse server's answers to a login and to "whose session token is this?"
    parseGet = jest
      .spyOn(axios, "get")
      .mockImplementation(async (url, config) => {
        if (url.endsWith("/login")) {
          if (loginFails) throw new Error("login failed");
          return { data: { sessionToken: validToken } };
        }
        const token = config.headers["X-Parse-Session-Token"];
        if (token === validToken)
          return { data: { objectId: myId, email: me, username: me } as User };
        if (token === "expired-token")
          throw { response: { status: 400, data: { code: 209 } } };
        throw { response: { status: 503 } };
      });
  });
  const tokenLookups = () =>
    parseGet.mock.calls.filter(([url]) => url.endsWith("/users/me")).length;

  async function request(options: {
    method?: string;
    token?: string;
    bookId?: string;
    query?: Record<string, string>;
  }) {
    const req = {
      method: options.method ?? (options.bookId ? "GET" : "POST"),
      headers: options.token ? { "authentication-token": options.token } : {},
      query: { env: "dev", ...options.query },
      params: { "id-and-action": options.bookId },
      body: options.bookId ? undefined : { instanceIds: ["a", "b"] },
    } as unknown as HttpRequest;
    return await books({} as Context, req);
  }
  const uploadersIn = async (options: Parameters<typeof request>[0]) => {
    const res = await request(options);
    expect(res.status).toBe(200);
    return res.body.results.map((b) => b.uploader);
  };
  const uploaderOf = async (bookId: string, token?: string) =>
    (await request({ bookId, token })).body.uploader;
  const statusOf = async (uploader: string, token?: string) =>
    (await request({ query: { uploader }, token })).status;

  it("shows the signed-in user their own email in full and masks other people's", async () => {
    expect(await uploadersIn({ token: validToken })).toEqual([
      { email: me },
      { email: "other.person@..." },
    ]);
  });

  it.each([
    ["a POST with no token", { method: "POST" }],
    ["a GET with no token", { method: "GET" }],
    ["a GET with a refused token", { method: "GET", token: "expired-token" }],
  ])("masks every email, without an error, for %s", async (_, options) => {
    expect(await uploadersIn(options)).toEqual([
      { email: "me@..." },
      { email: "other.person@..." },
    ]);
  });

  it("tells the editor, which looks books up with a POST, that its token was refused", async () => {
    const res = await request({ token: "expired-token" });
    expect(res.status).toBe(400);
    expect(res.body).toMatch(/^Unable to validate user/);
  });

  it("adds only the uploader's ID when the uploader is expanded", async () => {
    const uploaders = await uploadersIn({ query: { expand: "uploader" } });
    expect(uploaders[1]).toEqual({
      email: "other.person@...",
      id: "otherUser0",
    });
  });

  it("does not validate the token when there is none or no books are found", async () => {
    await uploadersIn({});
    getBooks.mockResolvedValue({ books: [], count: undefined });
    expect(await uploadersIn({ token: validToken })).toEqual([]);
    expect(parseGet).not.toHaveBeenCalled();
  });

  it("validates a token once for repeated queries", async () => {
    await uploadersIn({ token: validToken });
    expect((await uploadersIn({ token: validToken }))[0]).toEqual({
      email: me,
    });
    expect(tokenLookups()).toBe(1);
  });

  it("fails the query when the Parse server cannot say whether the token is good", async () => {
    await expect(
      request({ token: "good-token-but-parse-is-down" })
    ).rejects.toEqual({ response: { status: 503 } });
  });

  it("in the unit-test environment, uses the unit-test user, and masks when its login fails", async () => {
    const query = { env: "unit-test" };
    loginFails = true;
    expect((await uploadersIn({ query }))[0]).toEqual({ email: "me@..." });

    loginFails = false;
    expect((await uploadersIn({ query }))[0]).toEqual({ email: me });
    await uploadersIn({ query });
    expect(tokenLookups()).toBe(1);
  });

  it("applies the same rule to a query for one book", async () => {
    expect(await uploaderOf(myBook.objectId)).toEqual({ email: "me@..." });
    expect(await uploaderOf(myBook.objectId, validToken)).toEqual({
      email: me,
    });
    expect(await uploaderOf(otherBook.objectId, validToken)).toEqual({
      email: "other.person@...",
    });
  });

  it("lets only the signed-in user filter by their own email", async () => {
    expect(await statusOf(me)).toBe(403);
    expect(await statusOf(me, "expired-token")).toBe(403);
    expect(await statusOf("other.person@example.org", validToken)).toBe(403);
    const countOnly = { uploader: me, lang: "en", limit: "0", count: "true" };
    expect((await request({ query: countOnly })).status).toBe(403);
    expect(getBooks).not.toHaveBeenCalled();

    expect(await statusOf(me, validToken)).toBe(200);
    expect(getBooks).toHaveBeenCalledTimes(1);
  });
});

import { AzureFunction, Context, HttpRequest } from "@azure/functions";
import BloomParseServer, { User } from "../common/BloomParseServer";
import { Environment, getEnvironment } from "../common/utils";
import { handleUploadStart } from "./uploadStart";
import { handleUploadFinish } from "./uploadFinish";
import { getIdAndAction } from "./utils";
import {
  convertApiQueryParamsIntoParseAdditionalParams,
  convertApiQueryParamsIntoParseWhere,
  convertExpandParamToParseFields,
  reshapeBookRecord,
} from "./parseAdapters";

const books: AzureFunction = async function (
  context: Context,
  req: HttpRequest
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const env = getEnvironment(req);
  const parseServer = new BloomParseServer(env);

  const [bookDatabaseId, action] = getIdAndAction(req.params["id-and-action"]);
  req.params.id = bookDatabaseId;
  req.params.action = action;

  let userInfo: User | null = null;
  if (requiresAuthentication(req.method, action)) {
    userInfo = await getUserFromSession(parseServer, req);
    // for actions for which we need to validate the authentication token
    if (!userInfo) {
      context.res = {
        status: 400,
        body: "Unable to validate user. Did you include a valid Authentication-Token header?",
      };
      return context.res;
    }
  }

  if (bookDatabaseId) {
    // Do this before validating the book ID; see comment about 204/404 in handleDelete.
    if (req.method === "DELETE")
      return await handleDelete(context, userInfo, bookDatabaseId, parseServer);

    if (!isValidBookId(bookDatabaseId)) {
      context.res = {
        status: 400,
        body: "Invalid book ID",
      };
      return context.res;
    }

    if (!action) {
      // Query for a specific book
      return await handleGetOneBook(context, bookDatabaseId, req, parseServer);
    }

    switch (action) {
      case "upload-start":
        return await handleUploadStart(context, req, userInfo, env);
      case "upload-finish":
        return await handleUploadFinish(context, req, userInfo, env);
      case "permissions":
        return await handlePermissions(
          context,
          userInfo,
          bookDatabaseId,
          parseServer
        );

      default:
        context.res = {
          status: 400,
          body: "Invalid action type",
        };
        return context.res;
    }
  }

  // Endpoint is /books
  // i.e. no book ID, no action
  // We are querying for a collection of books.
  return await findBooks(context, req, parseServer);
};

async function findBooks(
  context: Context,
  req: HttpRequest,
  parseServer: BloomParseServer
) {
  // Hacking in this specific use case for now.
  // This is used by the editor to get the count of books in a language.
  // That count ignores any uploader, so a query with one takes the general path below.
  if (
    !req.query.uploader &&
    req.query.lang &&
    req.query.limit &&
    req.query.limit === "0" &&
    req.query.count &&
    req.query.count === "true"
  ) {
    const count = await parseServer.getBookCountByLanguage(req.query.lang);
    context.res = {
      status: 200,
      // A GET/POST to /books always returns an array of books, even if it's empty.
      // In this temporary, hacked use case, it is always empty.
      body: { results: [], count },
    };
    return context.res;
  }

  const query = { ...req.query };
  if (req.method === "POST" && req.body?.instanceIds?.length) {
    // POST to /books is a special case.
    // We treat it basically the same as a GET, but know we have to look
    // for something (so far, just instanceIds) in the body to tell us which books to return
    // (rather than just the query parameters).
    // We use a POST because the list of instanceIds might be too long for a GET request.
    // This is used by the editor to get a set of books by bookInstanceIds for the blorg status badges.
    query.instanceIds = req.body.instanceIds.join(",");
  }
  let user: User | null = null;
  if (query.uploader) {
    // Otherwise, anyone could find out which books go with an email address.
    user = await getSignedInUserIfAny(parseServer, req);
    if (!user || query.uploader !== user.email) {
      context.res = {
        status: 403,
        body: "The uploader parameter can only be the email address of the signed-in user.",
      };
      return context.res;
    }
  }
  const where = convertApiQueryParamsIntoParseWhere(query);
  const rawBookRecordsAndCount = await parseServer.getBooks(
    where,
    convertExpandParamToParseFields(query.expand),
    convertApiQueryParamsIntoParseAdditionalParams(query)
  );

  const isForClientUnitTest =
    parseServer.getEnvironment() === Environment.UNITTEST;
  // Only the user's own books show the uploader's full email, so there is no need to find out
  // who the user is when there are no books.
  if (!user && rawBookRecordsAndCount.books.length)
    user = await getSignedInUserIfAny(parseServer, req);
  const bookRecords = rawBookRecordsAndCount.books.map((book) =>
    reshapeBookRecord(book, query.expand, isForClientUnitTest, user?.objectId)
  );

  context.res = {
    status: 200,
    // Properties aren't included in objects if the value is undefined, so count
    // won't be returned if it is undefined (meaning the user didn't ask for it).
    body: { results: bookRecords, count: rawBookRecordsAndCount.count },
  };
  return context.res;
}

async function handlePermissions(
  context: Context,
  userInfo: User,
  bookDatabaseId: string,
  parseServer: BloomParseServer
) {
  const bookInfo = await parseServer.getBookByDatabaseId(bookDatabaseId);

  if (!bookInfo) {
    context.res = {
      status: 400,
      body: "Invalid book ID",
    };
    return context.res;
  }

  const isModerator = await parseServer.isModerator(userInfo);
  if (isModerator) {
    context.res = {
      status: 200,
      body: {
        reupload: true,
        becomeUploader: true,
        delete: true,
        editSurfaceMetadata: true,
        editAllMetadata: true,
      },
    };
    return context.res;
  }

  const isUploaderOrCollectionEditor =
    await BloomParseServer.isUploaderOrCollectionEditor(userInfo, bookInfo);
  context.res = {
    status: 200,
    body: {
      // Must be uploader or collection editor
      reupload: isUploaderOrCollectionEditor,
      becomeUploader: isUploaderOrCollectionEditor,
      delete: isUploaderOrCollectionEditor,
      editSurfaceMetadata: isUploaderOrCollectionEditor,

      // Must be moderator
      editAllMetadata: false,
    },
  };
  return context.res;
}

async function handleGetOneBook(
  context: Context,
  bookDatabaseId: string,
  req: HttpRequest,
  parseServer: BloomParseServer
) {
  const expandParam = req.query.expand;
  const parseFieldsToExpand = convertExpandParamToParseFields(expandParam);

  const rawParseBook = await parseServer.getBookByDatabaseId(
    bookDatabaseId,
    parseFieldsToExpand
  );
  if (!rawParseBook) {
    context.res = {
      status: 404,
      body: "Book not found",
    };
    return context.res;
  }
  const isForClientUnitTest =
    parseServer.getEnvironment() === Environment.UNITTEST;
  const bookRecord = reshapeBookRecord(
    rawParseBook,
    expandParam,
    isForClientUnitTest,
    (await getSignedInUserIfAny(parseServer, req))?.objectId
  );
  context.res = {
    status: 200,
    body: bookRecord,
  };
  return context.res;
}

async function handleDelete(
  context: Context,
  userInfo: User,
  bookDatabaseId: string,
  parseServer: BloomParseServer
) {
  try {
    const bookInfo = await parseServer.getBookByDatabaseId(bookDatabaseId, [
      "uploader",
    ]);

    if (bookInfo) {
      const isUploaderOrCollectionEditor =
        await BloomParseServer.isUploaderOrCollectionEditor(userInfo, bookInfo);

      let isModerator = false;
      if (!isUploaderOrCollectionEditor) {
        isModerator = await parseServer.isModerator(userInfo);
      }

      if (isUploaderOrCollectionEditor || isModerator) {
        let superUserSessionToken = null;
        if (!isModerator) {
          // Moderators and the book uploader have row-level permission to modify or delete
          // the book record in the database. Users who have permission to modify the book because they are
          // collection editors must make use of the super user to gain that permission in the database.
          superUserSessionToken = await parseServer.loginAsApiSuperUserIfNeeded(
            userInfo,
            bookInfo
          );
        }

        await parseServer.deleteBookRecord(
          bookDatabaseId,
          superUserSessionToken ?? userInfo.sessionToken
        );
      } else {
        context.res = {
          status: 403, // Forbidden
        };
        return context.res;
      }
    }

    // Return 204 even if the book wasn't found.
    // That's on the recommendation of https://github.com/microsoft/api-guidelines/blob/vNext/azure/Guidelines.md
    // which we've generally been trying to follow.
    context.res = {
      status: 204,
    };
    return context.res;
  } catch (e) {
    // This shouldn't happen. If the book record isn't there, we should have failed to get the book info above
    // (and returned a 204).
    // But in case two deletes happen at almost the same time, handle it again here.
    if (e.response.status === 404) {
      context.res = {
        status: 204,
      };
      return context.res;
    }

    context.res = {
      status: 500,
      body: "Unable to delete book",
    };
    return context.res;
  }
}

// Validate the session token and return the user info
async function getUserFromSession(
  parseServer: BloomParseServer,
  req: HttpRequest
): Promise<User | null> {
  // Note that req.headers' keys are all lower case.
  let authenticationToken: string;
  if (parseServer.getEnvironment() === Environment.UNITTEST) {
    authenticationToken = await parseServer.loginAsUnitTestUser();
  } else {
    authenticationToken = req.headers["authentication-token"];
  }
  return await parseServer.getLoggedInUserInfo(authenticationToken);
}

const kSignedInUserCacheMilliseconds = 5 * 60 * 1000;
const kSignedInUserCacheMaxSize = 1000;
const signedInUserCache = new Map<string, { user: User; expires: number }>();

// For requests that anyone may make, where the answer depends on who is asking.
// Returns null (never an error) when the request has no Authentication-Token, or the token is
// invalid or expired. The Bloom editor sends its token with every query, whether or not the
// token is still good, and must get its books either way.
// Valid tokens are remembered for a few minutes, because the editor repeats its queries (for
// its status badges) and each validation is a request to the parse server.
async function getSignedInUserIfAny(
  parseServer: BloomParseServer,
  req: HttpRequest
): Promise<User | null> {
  const env = parseServer.getEnvironment();
  // In the unit test environment, getUserFromSession ignores the token.
  if (env === Environment.UNITTEST)
    return await getUserFromSession(parseServer, req);

  const token = req.headers["authentication-token"];
  if (!token) return null;

  const key = `${env}:${token}`;
  const cached = signedInUserCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.user;

  const user = await getUserFromSession(parseServer, req);
  if (user) {
    if (signedInUserCache.size >= kSignedInUserCacheMaxSize)
      signedInUserCache.clear();
    signedInUserCache.set(key, {
      user,
      expires: Date.now() + kSignedInUserCacheMilliseconds,
    });
  }
  return user;
}

// We want this written in such a way that new actions require authentication by default.
function requiresAuthentication(
  method: string,
  action: string | null
): boolean {
  if (method === "DELETE") return true;

  // Usually any POST request would need authentication,
  // but we use POST when the url might be too long for a GET request.

  if (action) return true;

  return false;
}

function isValidBookId(bookDatabaseId: string): boolean {
  // Special case
  if (bookDatabaseId === "new") return true;

  // Check that it's a valid parse database ID
  return BloomParseServer.isValidDatabaseId(bookDatabaseId);
}

export default books;

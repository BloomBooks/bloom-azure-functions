import { Context } from "@azure/functions";
import BloomParseServer, { Book, User } from "../common/BloomParseServer";
import { getS3UrlFromPrefix } from "../common/s3";
import { Environment } from "../common/utils";
import { longRunningUploadFinish } from "./uploadFinish";

// Runs upload-finish with the Parse server's network calls replaced, and checks the book record
// it writes and the session it writes it with.
describe("upload-finish's uploader and ACL", () => {
  const env = Environment.UNITTEST;
  const bookId = "book1";
  const aclFor = (uploader: string) => ({
    "*": { read: true },
    "role:moderator": { write: true },
    [uploader]: { write: true },
  });
  const lockedOutACL = {
    "*": { read: true },
    "role:moderator": { write: true },
  };
  const userWithId = (objectId: string): User => ({
    objectId,
    email: `${objectId}@example.com`,
    username: `${objectId}@example.com`,
    sessionToken: `${objectId}-session`,
  });

  let modifyBookRecord: jest.SpyInstance;

  async function finishUpload(
    user: User,
    storedACL: Record<string, unknown>,
    becomeUploader: boolean
  ) {
    jest
      .spyOn(BloomParseServer.prototype, "getBookByDatabaseId")
      .mockResolvedValue({
        objectId: bookId,
        uploader: { objectId: "uploader" },
        ACL: storedACL,
      } as unknown as Book);
    jest
      .spyOn(BloomParseServer.prototype, "isModerator")
      .mockResolvedValue(false);
    jest
      .spyOn(BloomParseServer, "isUploaderOrCollectionEditor")
      .mockResolvedValue(true);
    jest
      .spyOn(BloomParseServer.prototype as any, "loginAsApiSuperUser")
      .mockResolvedValue("super-user-session");
    modifyBookRecord = jest
      .spyOn(BloomParseServer.prototype, "modifyBookRecord")
      .mockResolvedValue(undefined);

    const result = await longRunningUploadFinish(
      {
        bookRecord: {
          baseUrl: getS3UrlFromPrefix(bookId, env) + "/title/",
          updateSource: "test",
        },
        userInfo: user,
        env,
        bookId,
        becomeUploader,
      },
      { log: jest.fn() } as unknown as Context
    );
    expect(result).toEqual({});
    expect(modifyBookRecord).toHaveBeenCalledTimes(1);
    const [, record, sessionToken] = modifyBookRecord.mock.calls[0];
    return { record, sessionToken };
  }

  afterEach(() => jest.restoreAllMocks());

  it("keeps the write access of an uploader who re-uploads as uploader", async () => {
    const { record, sessionToken } = await finishUpload(
      userWithId("uploader"),
      aclFor("uploader"),
      true
    );
    expect(record.ACL).toEqual(aclFor("uploader"));
    expect(record.uploader.objectId).toBe("uploader");
    expect(sessionToken).toBe("uploader-session");
  });

  it.each([true, false])(
    "gives write access back to an uploader who has lost it, writing as the super user (becomeUploader %s)",
    async (becomeUploader) => {
      const { record, sessionToken } = await finishUpload(
        userWithId("uploader"),
        lockedOutACL,
        becomeUploader
      );
      expect(record.ACL).toEqual(aclFor("uploader"));
      expect(sessionToken).toBe("super-user-session");
    }
  );

  it("moves the uploader and its write access to a collection editor who becomes uploader", async () => {
    const { record, sessionToken } = await finishUpload(
      userWithId("editor"),
      aclFor("uploader"),
      true
    );
    expect(record.uploader.objectId).toBe("editor");
    expect(record.ACL).toEqual(aclFor("editor"));
    expect(sessionToken).toBe("super-user-session");
  });

  it("leaves the uploader and its write access alone when a collection editor uploads without becoming uploader", async () => {
    const { record } = await finishUpload(
      userWithId("editor"),
      aclFor("uploader"),
      false
    );
    expect(record.uploader).toBeUndefined();
    expect(record.ACL).toEqual(aclFor("uploader"));
  });
});

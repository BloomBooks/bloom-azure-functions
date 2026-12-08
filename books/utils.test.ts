import BloomParseServer from "../common/BloomParseServer";
import { getIdAndAction, uploaderAndACL } from "./utils";

describe("uploaderAndACL", () => {
  const aclFor = (uploader: string) => ({
    "*": { read: true },
    "role:moderator": { write: true },
    [uploader]: { write: true },
  });
  const book = (ACL: Record<string, unknown> = aclFor("previousUploader")) => ({
    uploader: { objectId: "previousUploader" },
    ACL,
  });
  const pointerTo = (objectId: string) => ({
    __type: "Pointer",
    className: "_User",
    objectId,
  });

  it("keeps the write access of a user who is already the uploader", () => {
    expect(uploaderAndACL(book(), "previousUploader", true)).toEqual({
      uploader: pointerTo("previousUploader"),
      ACL: aclFor("previousUploader"),
    });
  });

  it("moves the uploader and its write access to another user", () => {
    expect(uploaderAndACL(book(), "newUploader", true)).toEqual({
      uploader: pointerTo("newUploader"),
      ACL: aclFor("newUploader"),
    });
  });

  it("leaves the uploader and its write access alone when nobody becomes uploader", () => {
    expect(uploaderAndACL(book(), "collectionEditor", false)).toEqual({
      ACL: aclFor("previousUploader"),
    });
  });

  it.each([true, false])(
    "gives back the write access that an uploader has lost (becomeUploader %s)",
    (becomeUploader) => {
      const lockedOut = book({
        "*": { read: true },
        "role:moderator": { write: true },
      });
      expect(
        uploaderAndACL(lockedOut, "previousUploader", becomeUploader).ACL
      ).toEqual(aclFor("previousUploader"));
    }
  );

  it("drops write access that the book's ACL gives anyone but the uploader", () => {
    const withStranger = book({
      ...aclFor("previousUploader"),
      stranger: { write: true },
    });
    expect(uploaderAndACL(withStranger, "previousUploader", true).ACL).toEqual(
      aclFor("previousUploader")
    );
  });
});

describe("BloomParseServer.aclLetsUserWrite", () => {
  const ACL = {
    "*": { read: true },
    "role:moderator": { write: true },
    uploader: { write: true },
  };

  it("is true for a user the ACL gives write access", () => {
    expect(
      BloomParseServer.aclLetsUserWrite({ objectId: "uploader" }, { ACL })
    ).toBe(true);
  });

  it("is false for an uploader whose ACL entry is missing", () => {
    expect(
      BloomParseServer.aclLetsUserWrite(
        { objectId: "uploader" },
        { ACL: { "*": { read: true } } }
      )
    ).toBe(false);
  });

  it("is false for a user the ACL doesn't name", () => {
    expect(
      BloomParseServer.aclLetsUserWrite(
        { objectId: "collectionEditor" },
        { ACL }
      )
    ).toBe(false);
  });
});

describe("books utils", () => {
  it("parseIdAndPossibleAction handles no id or action", () => {
    let result = getIdAndAction("");
    expect(result).toEqual([null, null]);

    result = getIdAndAction(undefined);
    expect(result).toEqual([null, null]);
  });

  it("parseIdAndPossibleAction handles id and no action", () => {
    const result = getIdAndAction("123");
    expect(result).toEqual(["123", null]);
  });

  it("parseIdAndPossibleAction handles id and action", () => {
    const result = getIdAndAction("123:action");
    expect(result).toEqual(["123", "action"]);
  });

  it("parseIdAndPossibleAction handles pathological action with no id", () => {
    const result = getIdAndAction(":action");
    expect(result).toEqual([null, null]);
  });
});

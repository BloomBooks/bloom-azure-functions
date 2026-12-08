import { changesToBecomeUploader, getIdAndAction } from "./utils";

describe("changesToBecomeUploader", () => {
  const bookACL = () => ({
    "*": { read: true },
    "role:moderator": { write: true },
    previousUploader: { write: true },
  });
  const book = () => ({
    uploader: { objectId: "previousUploader" },
    ACL: bookACL(),
  });
  const pointerTo = (objectId: string) => ({
    __type: "Pointer",
    className: "_User",
    objectId,
  });

  it("keeps the write access of a user who is already the uploader", () => {
    expect(changesToBecomeUploader(book(), "previousUploader")).toEqual({
      uploader: pointerTo("previousUploader"),
      ACL: bookACL(),
    });
  });

  it("moves the uploader and its write access to another user", () => {
    const bookInfo = book();
    expect(changesToBecomeUploader(bookInfo, "newUploader")).toEqual({
      uploader: pointerTo("newUploader"),
      ACL: {
        "*": { read: true },
        "role:moderator": { write: true },
        newUploader: { write: true },
      },
    });
    // The book's own ACL is left as it was.
    expect(bookInfo.ACL).toEqual(bookACL());
  });

  it("gives write access to the user of a book that has no uploader", () => {
    expect(
      changesToBecomeUploader({ ACL: { "*": { read: true } } }, "newUploader")
    ).toEqual({
      uploader: pointerTo("newUploader"),
      ACL: { "*": { read: true }, newUploader: { write: true } },
    });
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

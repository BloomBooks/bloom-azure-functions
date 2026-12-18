// This file contains functions which sit in on the edge between the parse server and our books API.
// They don't belong in BloomParseServer because they are only applicable to the books API.
// But I wanted to extract all the parse-specific stuff from the general books API code.
// I think that makes the code cleaner now and will hopefully make it easier to replace
// parse with something else in the future.

import { HttpRequestQuery } from "@azure/functions";
import { Book } from "../common/BloomParseServer";
import {
  getBooleanFromQueryAsOneOrZero,
  getNumberFromQuery,
} from "../common/utils";

export function convertApiQueryParamsIntoParseAdditionalParams(
  query: HttpRequestQuery
): { limit?: number; skip?: number; count?: number } {
  const additionalParams = {
    // If no limit is specified, we get 100. That's never the default 
    // we want. Override it with a number which will retrieve all records.
    limit: getNumberFromQuery(query, "limit") ?? 10000000,
    skip: getNumberFromQuery(query, "offset"),
    count: getBooleanFromQueryAsOneOrZero(query, "count"),
  };

  return additionalParams;
}

export function convertExpandParamToParseFields(expandStr: string): string[] {
  // We actually have to get the full language and uploader records from parse either way
  // because even our unexpanded record contains the language tags and email addresses
  // and parse doesn't return those unless we ask for the full records.
  // And for now, those are the only two fields we can expand,
  // so there's no sense in doing extra processing like below.
  return ["langPointers", "uploader"];

  const parseFields = [];
  commaSeparatedStringToArray(expandStr).forEach((item) => {
    if (item === "languages") {
      parseFields.push("langPointers");
    } else {
      // This includes "uploader" but is also a catch-all for any other fields which match in name.
      parseFields.push(item);
    }
  });

  // We actually have to get the full language and uploader records from parse either way
  // because even our unexpanded record contains the language tags and email addresses
  // and parse doesn't return those unless we ask for the full records.
  if (!parseFields.includes("langPointers")) parseFields.push("langPointers");
  if (!parseFields.includes("uploader")) parseFields.push("uploader");

  return parseFields;
}

export function convertApiQueryParamsIntoParseWhere(
  query: HttpRequestQuery
): string {
  const {
    lang: langParam,
    uploader: uploaderParam,
    instanceIds: instanceIdsParam,
  } = query;
  const whereParts = [];

  // If one of these xParam variables is falsy, either the user didn't include it in the query
  // or they included it but didn't provide a value (e.g. `?lang=`).
  // We are treating both the same. The idea is, if the user didn't provide a value,
  // we treat it as the default value, which is unconstrained.
  if (langParam) {
    const langs = wrapCommaSeparatedListInQuotes(langParam);
    whereParts.push(
      `"langPointers":{"$inQuery":{"where":{"isoCode":{"$in":[${langs}]}},"className":"language"}}`
    );
  }
  if (uploaderParam) {
    const uploaders = wrapCommaSeparatedListInQuotes(uploaderParam);
    whereParts.push(
      `"uploader":{"$inQuery":{"where":{"email":{"$in":[${uploaders}]}},"className":"_User"}}`
    );
  }
  if (instanceIdsParam) {
    const instanceIds = wrapCommaSeparatedListInQuotes(instanceIdsParam);
    whereParts.push(`"bookInstanceId":{"$in":[${instanceIds}]}`);
  }
  return `{${whereParts.join(",")}}`;
}

function wrapCommaSeparatedListInQuotes(commaSeparatedList: string): string {
  if (!commaSeparatedList) return "";

  return commaSeparatedList
    .split(",")
    .map((item) => `"${item}"`)
    .join(",");
}

// Returns "name@..." for "name@example.com", the form in which Bloom Library and the Bloom editor
// show another person's email.
export function maskEmail(email: string): string {
  if (!email) return "";
  const index = email.lastIndexOf("@");
  if (index < 0) return email; // not an email address
  return email.substring(0, index + 1) + "...";
}

// Given a raw parse book record, reshape it into the format we want to return
// from our API.
// The uploader's email is returned in full only when the book's uploader is the user
// with the ID idOfSignedInUser. Otherwise, it is masked.
export function reshapeBookRecord(
  book: Book,
  expandStr: string = null,
  isForClientUnitTest = false,
  idOfSignedInUser?: string
) {
  const expand = expandStr ? commaSeparatedStringToArray(expandStr) : [];

  // Whitelist just the fields we want.
  // If we change out minds and decide to blacklist, we can just do
  // const reshapedBook = {...book};
  // and then delete the fields we don't want.
  const {
    // editor uses
    createdAt,
    updatedAt,
    baseUrl,
    draft,
    phashOfFirstContentImage,
    inCirculation,
    harvestState,
    brandingProjectName,
    // assumed to be needed by blorg eventually... there will certainly be more
    lastUploaded,
    tags,
    summary,
    features,
    bookLineage,
  } = book as any;
  const reshapedBook = {
    createdAt,
    updatedAt,
    baseUrl,
    draft,
    phashOfFirstContentImage,
    inCirculation,
    harvestState,
    brandingProjectName,
    lastUploaded,
    tags,
    summary,
    features,
    bookLineage,
  } as any;

  reshapedBook["id"] = book.objectId;
  reshapedBook["instanceId"] = book.bookInstanceId;

  reshapedBook["titles"] = [];
  if (book["allTitles"]) {
    let allTitlesObject;
    try {
      allTitlesObject = JSON.parse(book["allTitles"]);
    } catch (e) {
      try {
        // Properly encoded JSON strings will have \n escaped as \\n,
        // but we don't have properly encoded JSON, apparently.
        allTitlesObject = JSON.parse(book["allTitles"].replaceAll("\n", "\\n"));
      } catch (e2) {
        console.error(
          `Error parsing allTitles for book ${book.objectId}, ${book[
            "allTitles"
          ].replaceAll("\n", "\\n")}:  ${e2}`
        );
      }
    }
    for (const lang in allTitlesObject) {
      reshapedBook["titles"].push({
        lang: lang,
        title: allTitlesObject[lang],
      });
    }
  }

  reshapedBook["titleFromUpload"] = book["title"];

  reshapedBook["languages"] = [];
  (book["langPointers"] ?? []).forEach((langPointer) => {
    if (expand.includes("languages"))
      reshapedBook["languages"].push({
        id: langPointer.objectId,
        tag: langPointer.isoCode,
        name: langPointer.name,
        englishName: langPointer.englishName,
        usageCount: langPointer.usageCount,
      });
    else
      reshapedBook["languages"].push({
        tag: langPointer.isoCode,
      });
  });

  // Installed Bloom editors (6.0 and later) read uploader.email from every record without a
  // null check, so every record must have an uploader object. They also find the user's own
  // copy of a book by comparing uploader.email with the user's full email.
  const isOwnBook =
    !!idOfSignedInUser && book.uploader.objectId === idOfSignedInUser;
  reshapedBook["uploader"] = {
    email: isOwnBook
      ? book.uploader.username
      : maskEmail(book.uploader.username),
  };
  if (expand.includes("uploader")) {
    reshapedBook["uploader"]["id"] = book.uploader.objectId;
  }

  // Simplify all date fields to ISO strings
  for (const field in reshapedBook) {
    if (
      reshapedBook[field] instanceof Object &&
      reshapedBook[field].__type === "Date"
    ) {
      reshapedBook[field] = reshapedBook[field].iso;
    }
  }

  // There are a couple fields which the client (Bloom editor) unit tests check as an integration test
  // of the wider system. But we don't want to return them with the book record in
  // general since we don't think any real clients will ever use them.
  if (isForClientUnitTest) {
    reshapedBook["updateSource"] = book.updateSource;
    reshapedBook["uploadPendingTimestamp"] = book.uploadPendingTimestamp;
  }

  return reshapedBook;
}

function commaSeparatedStringToArray(commaSeparatedString: string): string[] {
  return commaSeparatedString.split(",").map((item) => item.trim());
}

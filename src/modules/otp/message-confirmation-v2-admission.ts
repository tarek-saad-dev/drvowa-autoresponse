/** Release gate only. Does not import DB, auth lookup, provider or runtime code. */
export function isMessageConfirmationV2Available():boolean {
  // Intentionally hard OFF; an environment variable cannot activate this path.
  return false;
}
const headers={"Cache-Control":"private, no-store, max-age=0","X-Robots-Tag":"noindex","X-Content-Type-Options":"nosniff"};
/** While hard OFF, do not even read the body, look up bearer tokens, resolve mappings,
 * touch SQL or call provider/runtime code. A well-formed header is not authentication. */
export function rejectOffMessageConfirmationV2(request:Request):Response {
  if(!/^Bearer [^\s]+$/i.test(request.headers.get("authorization")??""))
    return Response.json({code:"UNAUTHORIZED"},{status:401,headers});
  return Response.json({code:"MESSAGE_CONFIRMATION_UNAVAILABLE"},{status:503,headers});
}

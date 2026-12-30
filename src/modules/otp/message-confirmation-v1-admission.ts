/** V1 customer-sent login message confirmation is dormant. Its schema is not
 * registered; environment values cannot enable it. Ordinary six-digit OTP
 * routes do not import this gate. Any future release requires reviewed code. */
export function isMessageConfirmationV1Available():boolean {
 return false;
}
const headers={"Cache-Control":"private, no-store, max-age=0","X-Robots-Tag":"noindex","X-Content-Type-Options":"nosniff"};
/** A well-formed header is not authentication. Hard OFF denies before body/auth/SQL. */
export function rejectOffMessageConfirmationV1(request:Request):Response {
 if(!/^Bearer [^\s]+$/i.test(request.headers.get("authorization")??""))return Response.json({code:"UNAUTHORIZED"},{status:401,headers});
 return Response.json({code:"MESSAGE_CONFIRMATION_UNAVAILABLE"},{status:503,headers});
}

-- Minimal synthetic replay markers, not customer messages or backups.
-- Keep markers while WhatsApp history can be replayed; hard capacity blocks
-- future pilot sends instead of evicting a marker that might still be needed.
IF OBJECT_ID(N'dbo.TblWhatsAppLiveTestReplayMarker',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.TblWhatsAppLiveTestReplayMarker(
  Fingerprint binary(32) NOT NULL CONSTRAINT PK_WhatsAppLiveTestReplayMarker PRIMARY KEY,
  ClaimedAtUtc datetime2(3) NOT NULL,
  ExpiresAtUtc datetime2(3) NOT NULL,
  CONSTRAINT CK_WhatsAppLiveTestReplayMarker_Window CHECK(ExpiresAtUtc>ClaimedAtUtc AND DATEDIFF(second,ClaimedAtUtc,ExpiresAtUtc)<=92)
 );
END;
GO

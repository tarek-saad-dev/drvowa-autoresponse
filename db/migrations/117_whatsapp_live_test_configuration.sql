-- Configuration only; no live sends are enabled by this migration.
IF OBJECT_ID(N'dbo.TblWhatsAppLiveTestConfig', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblWhatsAppLiveTestConfig (
    ConfigID tinyint NOT NULL CONSTRAINT PK_WhatsAppLiveTestConfig PRIMARY KEY,
    PhoneE164 varchar(16) NULL,
    Revision int NOT NULL CONSTRAINT DF_WhatsAppLiveTestConfig_Revision DEFAULT 0,
    UpdatedAtUtc datetime2 NULL,
    UpdatedByUserID uniqueidentifier NULL,
    CONSTRAINT CK_WhatsAppLiveTestConfig_Singleton CHECK (ConfigID = 1),
    CONSTRAINT CK_WhatsAppLiveTestConfig_Phone CHECK (
      PhoneE164 IS NULL OR (LEN(PhoneE164) BETWEEN 9 AND 16 AND LEFT(PhoneE164,1) = '+' AND SUBSTRING(PhoneE164,2,1) BETWEEN '1' AND '9' AND SUBSTRING(PhoneE164,2,15) NOT LIKE '%[^0-9]%')
    )
  );
END;
GO
IF NOT EXISTS (SELECT 1 FROM dbo.TblWhatsAppLiveTestConfig WHERE ConfigID = 1)
  INSERT INTO dbo.TblWhatsAppLiveTestConfig (ConfigID) VALUES (1);
GO

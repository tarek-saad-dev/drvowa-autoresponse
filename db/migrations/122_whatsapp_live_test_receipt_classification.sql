-- Preserve existing receipt ledger; classify only exact authenticated diagnostic inbound.
IF COL_LENGTH(N'dbo.TblRuntimeInboundReceipt',N'IsLiveTest') IS NULL
 ALTER TABLE dbo.TblRuntimeInboundReceipt ADD IsLiveTest bit NOT NULL CONSTRAINT DF_RuntimeReceipt_IsLiveTest DEFAULT 0;
GO

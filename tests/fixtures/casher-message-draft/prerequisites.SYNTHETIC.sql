-- Synthetic prerequisites only for the exact pinned 026/042 Casher schema.
-- Test creates an empty last132_agent database on an isolated local SQL service.
IF DB_NAME()<>N'last132_agent' THROW 51200,'SYNTHETIC_DATABASE_REQUIRED',1;
IF OBJECT_ID(N'dbo.Tenant',N'U') IS NOT NULL OR OBJECT_ID(N'dbo.TblClient',N'U') IS NOT NULL
 THROW 51201,'SYNTHETIC_DATABASE_MUST_BE_EMPTY',1;
CREATE TABLE dbo.Tenant(TenantId UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,Code NVARCHAR(64) NOT NULL UNIQUE,Status NVARCHAR(16) NOT NULL);
CREATE TABLE dbo.TblClient(ClientID INT NOT NULL PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.Tenant(TenantId),Mobile NVARCHAR(30) NOT NULL,Name NVARCHAR(120) NOT NULL);

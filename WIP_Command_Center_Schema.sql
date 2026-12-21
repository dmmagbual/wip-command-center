/*==============================================================================
  WIP Command Center - Azure SQL Schema (v1.0)
  Multi-tenant hydraulic cylinder repair workshop management system
  Author: Danilo M. Magbual. All rights reserved.
  Target: Azure SQL Database / SQL Server 2019+
  Notes:
    - Shared-schema multi-tenancy: TenantId on every business table.
    - RowVersion for optimistic concurrency.
    - Money = DECIMAL(18,2) base PGK; FxRate = DECIMAL(18,6).
    - All names tenant-scoped where a natural key exists (e.g. email, doc no).
==============================================================================*/

------------------------------------------------------------------------------
-- 0. PROVIDER-LEVEL (above the tenant boundary)
------------------------------------------------------------------------------
CREATE TABLE dbo.Tenants (
    TenantId          INT IDENTITY(1,1) CONSTRAINT PK_Tenants PRIMARY KEY,
    TenantCode        NVARCHAR(20)  NOT NULL,
    WorkshopName      NVARCHAR(150) NOT NULL,
    Country           NVARCHAR(60)  NULL,
    BaseCurrency      CHAR(3)       NOT NULL CONSTRAINT DF_Tenants_Ccy DEFAULT('PGK'),
    IsActive          BIT           NOT NULL CONSTRAINT DF_Tenants_Active DEFAULT(1),
    CreatedAtUtc      DATETIME2(0)  NOT NULL CONSTRAINT DF_Tenants_Created DEFAULT(SYSUTCDATETIME()),
    RowVer            ROWVERSION,
    CONSTRAINT UQ_Tenants_Code UNIQUE (TenantCode)
);

CREATE TABLE dbo.Licenses (
    LicenseId         INT IDENTITY(1,1) CONSTRAINT PK_Licenses PRIMARY KEY,
    TenantId          INT           NOT NULL,
    LicenseKey        NVARCHAR(500) NOT NULL,   -- signed token
    Plan              NVARCHAR(40)  NOT NULL,   -- e.g. Standard / Pro
    SeatLimit         INT           NOT NULL CONSTRAINT DF_Lic_Seats DEFAULT(10),
    IssuedOn          DATE          NOT NULL,
    ExpiresOn         DATE          NULL,
    Status            NVARCHAR(20)  NOT NULL CONSTRAINT DF_Lic_Status DEFAULT('Active'),
    RowVer            ROWVERSION,
    CONSTRAINT FK_Licenses_Tenant FOREIGN KEY (TenantId) REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT CK_Lic_Status CHECK (Status IN ('Active','Expired','Suspended','Revoked'))
);

------------------------------------------------------------------------------
-- 1. SECURITY: Roles, Users, RolePermissions
------------------------------------------------------------------------------
CREATE TABLE dbo.Roles (
    RoleId            INT IDENTITY(1,1) CONSTRAINT PK_Roles PRIMARY KEY,
    RoleCode          NVARCHAR(20)  NOT NULL,
    RoleName          NVARCHAR(80)  NOT NULL,
    IsSystemRole      BIT           NOT NULL CONSTRAINT DF_Roles_Sys DEFAULT(0),
    CONSTRAINT UQ_Roles_Code UNIQUE (RoleCode)
);

CREATE TABLE dbo.Permissions (
    PermissionId      INT IDENTITY(1,1) CONSTRAINT PK_Permissions PRIMARY KEY,
    PermCode          NVARCHAR(60)  NOT NULL,
    Description       NVARCHAR(200) NULL,
    CONSTRAINT UQ_Perm_Code UNIQUE (PermCode)
);

CREATE TABLE dbo.RolePermissions (
    RoleId            INT NOT NULL,
    PermissionId      INT NOT NULL,
    CONSTRAINT PK_RolePermissions PRIMARY KEY (RoleId, PermissionId),
    CONSTRAINT FK_RP_Role FOREIGN KEY (RoleId) REFERENCES dbo.Roles(RoleId),
    CONSTRAINT FK_RP_Perm FOREIGN KEY (PermissionId) REFERENCES dbo.Permissions(PermissionId)
);

CREATE TABLE dbo.Users (
    UserId            INT IDENTITY(1,1) CONSTRAINT PK_Users PRIMARY KEY,
    TenantId          INT           NOT NULL,
    Email             NVARCHAR(256) NOT NULL,   -- username
    FullName          NVARCHAR(150) NOT NULL,
    PasswordHash      VARBINARY(512) NOT NULL,
    PasswordSalt      VARBINARY(128) NOT NULL,
    MustChangePassword BIT          NOT NULL CONSTRAINT DF_Users_MustChg DEFAULT(1),
    Status            NVARCHAR(20)  NOT NULL CONSTRAINT DF_Users_Status DEFAULT('Active'),
    LastLoginUtc      DATETIME2(0)  NULL,
    FailedLoginCount  INT           NOT NULL CONSTRAINT DF_Users_Fail DEFAULT(0),
    CreatedByUserId   INT           NULL,
    CreatedAtUtc      DATETIME2(0)  NOT NULL CONSTRAINT DF_Users_Created DEFAULT(SYSUTCDATETIME()),
    ModifiedAtUtc     DATETIME2(0)  NULL,
    RowVer            ROWVERSION,
    CONSTRAINT FK_Users_Tenant FOREIGN KEY (TenantId) REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT UQ_Users_Email UNIQUE (TenantId, Email),
    CONSTRAINT CK_Users_Status CHECK (Status IN ('Active','Inactive'))
);

CREATE TABLE dbo.UserRoles (
    UserId            INT NOT NULL,
    RoleId            INT NOT NULL,
    CONSTRAINT PK_UserRoles PRIMARY KEY (UserId, RoleId),
    CONSTRAINT FK_UR_User FOREIGN KEY (UserId) REFERENCES dbo.Users(UserId),
    CONSTRAINT FK_UR_Role FOREIGN KEY (RoleId) REFERENCES dbo.Roles(RoleId)
);

------------------------------------------------------------------------------
-- 2. CONFIG: Settings, NumberSequences, Suppliers
------------------------------------------------------------------------------
CREATE TABLE dbo.Settings (
    SettingId         INT IDENTITY(1,1) CONSTRAINT PK_Settings PRIMARY KEY,
    TenantId          INT           NOT NULL,
    SettingKey        NVARCHAR(60)  NOT NULL,
    SettingValue      NVARCHAR(400) NULL,
    RowVer            ROWVERSION,
    CONSTRAINT FK_Settings_Tenant FOREIGN KEY (TenantId) REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT UQ_Settings UNIQUE (TenantId, SettingKey)
);
-- Seeded keys per tenant: DefaultLabourRate, GstRate, BaseCurrency,
-- Prefix_WO, Prefix_CRR, Prefix_DAR, Prefix_EST, Prefix_SO, Prefix_PO,
-- Prefix_MRS, Prefix_QC, Prefix_INV, Prefix_DN, LicenseExpiryPolicy

CREATE TABLE dbo.NumberSequences (
    SequenceId        INT IDENTITY(1,1) CONSTRAINT PK_NumberSequences PRIMARY KEY,
    TenantId          INT           NOT NULL,
    DocType           NVARCHAR(20)  NOT NULL,   -- WO, CRR, DAR, EST, SO, PO, MRS, QC, INV, DN
    Prefix            NVARCHAR(20)  NOT NULL,
    NextNumber        BIGINT        NOT NULL CONSTRAINT DF_Seq_Next DEFAULT(1),
    PadWidth          TINYINT       NOT NULL CONSTRAINT DF_Seq_Pad DEFAULT(6),
    RowVer            ROWVERSION,
    CONSTRAINT FK_Seq_Tenant FOREIGN KEY (TenantId) REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT UQ_Seq UNIQUE (TenantId, DocType)
);

CREATE TABLE dbo.Suppliers (
    SupplierId        INT IDENTITY(1,1) CONSTRAINT PK_Suppliers PRIMARY KEY,
    TenantId          INT           NOT NULL,
    SupplierCode      NVARCHAR(30)  NOT NULL,
    SupplierName      NVARCHAR(150) NOT NULL,
    Currency          CHAR(3)       NULL,
    ContactInfo       NVARCHAR(300) NULL,
    NetSuiteRef       NVARCHAR(60)  NULL,
    IsActive          BIT           NOT NULL CONSTRAINT DF_Sup_Active DEFAULT(1),
    RowVer            ROWVERSION,
    CONSTRAINT FK_Sup_Tenant FOREIGN KEY (TenantId) REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT UQ_Sup_Code UNIQUE (TenantId, SupplierCode)
);

------------------------------------------------------------------------------
-- 3. CUSTOMERS & CORES
------------------------------------------------------------------------------
CREATE TABLE dbo.Customers (
    CustomerId        INT IDENTITY(1,1) CONSTRAINT PK_Customers PRIMARY KEY,
    TenantId          INT           NOT NULL,
    CustomerCode      NVARCHAR(30)  NOT NULL,
    CustomerName      NVARCHAR(150) NOT NULL,
    Currency          CHAR(3)       NULL,
    ContactInfo       NVARCHAR(300) NULL,
    NetSuiteRef       NVARCHAR(60)  NULL,
    IsActive          BIT           NOT NULL CONSTRAINT DF_Cust_Active DEFAULT(1),
    RowVer            ROWVERSION,
    CONSTRAINT FK_Cust_Tenant FOREIGN KEY (TenantId) REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT UQ_Cust_Code UNIQUE (TenantId, CustomerCode)
);

------------------------------------------------------------------------------
-- 4. WORK ORDERS + status history
------------------------------------------------------------------------------
CREATE TABLE dbo.WorkOrders (
    WorkOrderId       INT IDENTITY(1,1) CONSTRAINT PK_WorkOrders PRIMARY KEY,
    TenantId          INT           NOT NULL,
    WoNumber          NVARCHAR(40)  NOT NULL,   -- CUST-MMYY-SEQ
    CustomerId        INT           NOT NULL,
    CoreDescription   NVARCHAR(300) NOT NULL,
    ScopeOfRepair     NVARCHAR(MAX) NULL,
    Status            NVARCHAR(30)  NOT NULL CONSTRAINT DF_WO_Status DEFAULT('OPEN'),
    DateReceived      DATE          NULL,
    DateQuoted        DATE          NULL,
    DateReleased      DATE          NULL,
    DateAssembly      DATE          NULL,
    DateInvoiced      DATE          NULL,
    DateClosed        DATE          NULL,
    CustomerPoNumber  NVARCHAR(60)  NULL,
    CustomerPoDate    DATE          NULL,
    CreatedByUserId   INT           NULL,
    CreatedAtUtc      DATETIME2(0)  NOT NULL CONSTRAINT DF_WO_Created DEFAULT(SYSUTCDATETIME()),
    ModifiedAtUtc     DATETIME2(0)  NULL,
    RowVer            ROWVERSION,
    CONSTRAINT FK_WO_Tenant   FOREIGN KEY (TenantId)   REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_WO_Customer FOREIGN KEY (CustomerId) REFERENCES dbo.Customers(CustomerId),
    CONSTRAINT UQ_WO_Number   UNIQUE (TenantId, WoNumber),
    CONSTRAINT CK_WO_Status CHECK (Status IN
        ('OPEN','IN DISASSEMBLY','INSPECTED','QUOTED','ON HOLD','RELEASED FOR REPAIR',
         'IN REPAIR','QC PASSED','PACKED','READY - AWAITING INVOICE','INVOICED','CLOSED','RETURNED'))
);

CREATE TABLE dbo.WorkOrderStatusHistory (
    StatusHistId      INT IDENTITY(1,1) CONSTRAINT PK_WOStatusHist PRIMARY KEY,
    TenantId          INT           NOT NULL,
    WorkOrderId       INT           NOT NULL,
    OldStatus         NVARCHAR(30)  NULL,
    NewStatus         NVARCHAR(30)  NOT NULL,
    ChangedByUserId   INT           NULL,
    ChangedAtUtc      DATETIME2(0)  NOT NULL CONSTRAINT DF_WOSH_At DEFAULT(SYSUTCDATETIME()),
    Note              NVARCHAR(400) NULL,
    CONSTRAINT FK_WOSH_Tenant FOREIGN KEY (TenantId)    REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_WOSH_WO     FOREIGN KEY (WorkOrderId) REFERENCES dbo.WorkOrders(WorkOrderId)
);

------------------------------------------------------------------------------
-- 5. QUOTES (labour + material lines), approvals, supplementary quotes
------------------------------------------------------------------------------
CREATE TABLE dbo.Quotes (
    QuoteId           INT IDENTITY(1,1) CONSTRAINT PK_Quotes PRIMARY KEY,
    TenantId          INT           NOT NULL,
    WorkOrderId       INT           NOT NULL,
    QuoteNumber       NVARCHAR(40)  NOT NULL,   -- EST-AP-XXXXXX
    QuoteType         NVARCHAR(20)  NOT NULL CONSTRAINT DF_Q_Type DEFAULT('Primary'),
    Status            NVARCHAR(25)  NOT NULL CONSTRAINT DF_Q_Status DEFAULT('Draft'),
    Currency          CHAR(3)       NOT NULL CONSTRAINT DF_Q_Ccy DEFAULT('PGK'),
    FxRate            DECIMAL(18,6) NOT NULL CONSTRAINT DF_Q_Fx DEFAULT(1),
    TotalLabour       DECIMAL(18,2) NOT NULL CONSTRAINT DF_Q_Lab DEFAULT(0),
    TotalMaterial     DECIMAL(18,2) NOT NULL CONSTRAINT DF_Q_Mat DEFAULT(0),
    GstRate           DECIMAL(9,4)  NOT NULL CONSTRAINT DF_Q_Gst DEFAULT(0.10),
    GstAmount         DECIMAL(18,2) NOT NULL CONSTRAINT DF_Q_GstAmt DEFAULT(0),
    GrandTotal        DECIMAL(18,2) NOT NULL CONSTRAINT DF_Q_Grand DEFAULT(0),
    HasZeroCostFlag   BIT           NOT NULL CONSTRAINT DF_Q_Zero DEFAULT(0),
    IssuedAtUtc       DATETIME2(0)  NULL,
    CreatedByUserId   INT           NULL,
    CreatedAtUtc      DATETIME2(0)  NOT NULL CONSTRAINT DF_Q_Created DEFAULT(SYSUTCDATETIME()),
    RowVer            ROWVERSION,
    CONSTRAINT FK_Q_Tenant FOREIGN KEY (TenantId)    REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_Q_WO     FOREIGN KEY (WorkOrderId) REFERENCES dbo.WorkOrders(WorkOrderId),
    CONSTRAINT UQ_Q_Number UNIQUE (TenantId, QuoteNumber),
    CONSTRAINT CK_Q_Type   CHECK (QuoteType IN ('Primary','Supplementary')),
    CONSTRAINT CK_Q_Status CHECK (Status IN
        ('Draft','Pending1st','Pending2nd','Approved','Issued','Accepted','Superseded','Rejected'))
);

CREATE TABLE dbo.QuoteLabourLines (
    LabourLineId      INT IDENTITY(1,1) CONSTRAINT PK_QLabour PRIMARY KEY,
    TenantId          INT           NOT NULL,
    QuoteId           INT           NOT NULL,
    StageName         NVARCHAR(80)  NOT NULL,   -- Disassembly, Machining, ...
    EstHours          DECIMAL(9,2)  NOT NULL CONSTRAINT DF_QL_Hrs DEFAULT(0),
    HourlyRate        DECIMAL(18,2) NOT NULL CONSTRAINT DF_QL_Rate DEFAULT(0),
    LineTotal         AS (CAST(EstHours * HourlyRate AS DECIMAL(18,2))) PERSISTED,
    ActualHours       DECIMAL(9,2)  NULL,
    SortOrder         INT           NOT NULL CONSTRAINT DF_QL_Sort DEFAULT(0),
    CONSTRAINT FK_QL_Tenant FOREIGN KEY (TenantId) REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_QL_Quote  FOREIGN KEY (QuoteId)  REFERENCES dbo.Quotes(QuoteId)
);

CREATE TABLE dbo.QuoteMaterialLines (
    MaterialLineId    INT IDENTITY(1,1) CONSTRAINT PK_QMaterial PRIMARY KEY,
    TenantId          INT           NOT NULL,
    QuoteId           INT           NOT NULL,
    ItemCode          NVARCHAR(60)  NULL,       -- blank/temp when not in inventory
    Description       NVARCHAR(300) NOT NULL,
    Qty               DECIMAL(18,3) NOT NULL CONSTRAINT DF_QM_Qty DEFAULT(0),  -- zero/neg allowed
    Unit              NVARCHAR(20)  NULL,
    SupplierId        INT           NULL,
    UnitCostSnapshot  DECIMAL(18,2) NOT NULL CONSTRAINT DF_QM_Cost DEFAULT(0),
    Currency          CHAR(3)       NOT NULL CONSTRAINT DF_QM_Ccy DEFAULT('PGK'),
    FxRate            DECIMAL(18,6) NOT NULL CONSTRAINT DF_QM_Fx DEFAULT(1),
    LineTotal         AS (CAST(Qty * UnitCostSnapshot AS DECIMAL(18,2))) PERSISTED,
    InInventory       BIT           NOT NULL CONSTRAINT DF_QM_InInv DEFAULT(0),
    LineStatus        NVARCHAR(25)  NOT NULL CONSTRAINT DF_QM_Status DEFAULT('NotInInventory'),
    InventoryItemId   INT           NULL,
    VendorPoId        INT           NULL,
    CONSTRAINT FK_QM_Tenant  FOREIGN KEY (TenantId)   REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_QM_Quote   FOREIGN KEY (QuoteId)    REFERENCES dbo.Quotes(QuoteId),
    CONSTRAINT FK_QM_Supplier FOREIGN KEY (SupplierId) REFERENCES dbo.Suppliers(SupplierId),
    CONSTRAINT CK_QM_Status CHECK (LineStatus IN
        ('Available','AwaitingPurchase','NotInInventory','Confirmed','RequiresPurchase'))
);

CREATE TABLE dbo.QuoteApprovals (
    ApprovalId        INT IDENTITY(1,1) CONSTRAINT PK_QApprovals PRIMARY KEY,
    TenantId          INT           NOT NULL,
    QuoteId           INT           NOT NULL,
    Tier              TINYINT       NOT NULL,   -- 1 = WM, 2 = OPS
    Decision          NVARCHAR(15)  NOT NULL,   -- Approved / Rejected
    ApprovedByUserId  INT           NULL,
    ApprovedAtUtc     DATETIME2(0)  NOT NULL CONSTRAINT DF_QA_At DEFAULT(SYSUTCDATETIME()),
    QuoteRowVerHex    NVARCHAR(40)  NULL,       -- version approved (immutability check)
    Comment           NVARCHAR(400) NULL,
    CONSTRAINT FK_QA_Tenant FOREIGN KEY (TenantId) REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_QA_Quote  FOREIGN KEY (QuoteId)  REFERENCES dbo.Quotes(QuoteId),
    CONSTRAINT CK_QA_Tier   CHECK (Tier IN (1,2)),
    CONSTRAINT CK_QA_Dec    CHECK (Decision IN ('Approved','Rejected'))
);

------------------------------------------------------------------------------
-- 6. SALES ORDERS
------------------------------------------------------------------------------
CREATE TABLE dbo.SalesOrders (
    SalesOrderId      INT IDENTITY(1,1) CONSTRAINT PK_SalesOrders PRIMARY KEY,
    TenantId          INT           NOT NULL,
    WorkOrderId       INT           NOT NULL,
    QuoteId           INT           NOT NULL,
    SoNumber          NVARCHAR(40)  NOT NULL,   -- SO-AP-XXXXXX
    CustomerPoNumber  NVARCHAR(60)  NOT NULL,
    SoDate            DATE          NOT NULL,
    ReleasedByUserId  INT           NULL,       -- WM release for repair
    ReleasedAtUtc     DATETIME2(0)  NULL,
    RowVer            ROWVERSION,
    CONSTRAINT FK_SO_Tenant FOREIGN KEY (TenantId)    REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_SO_WO     FOREIGN KEY (WorkOrderId) REFERENCES dbo.WorkOrders(WorkOrderId),
    CONSTRAINT FK_SO_Quote  FOREIGN KEY (QuoteId)     REFERENCES dbo.Quotes(QuoteId),
    CONSTRAINT UQ_SO_Number UNIQUE (TenantId, SoNumber)
);

------------------------------------------------------------------------------
-- 7. INVENTORY + effective-dated cost history
------------------------------------------------------------------------------
CREATE TABLE dbo.InventoryItems (
    InventoryItemId   INT IDENTITY(1,1) CONSTRAINT PK_Inventory PRIMARY KEY,
    TenantId          INT           NOT NULL,
    ItemCode          NVARCHAR(60)  NOT NULL,
    Description       NVARCHAR(300) NOT NULL,
    Category          NVARCHAR(80)  NULL,
    Unit              NVARCHAR(20)  NULL,
    QtyOnHand         DECIMAL(18,3) NOT NULL CONSTRAINT DF_Inv_Qty DEFAULT(0),
    CurrentUnitCost   DECIMAL(18,2) NOT NULL CONSTRAINT DF_Inv_Cost DEFAULT(0),
    Currency          CHAR(3)       NOT NULL CONSTRAINT DF_Inv_Ccy DEFAULT('PGK'),
    DefaultSupplierId INT           NULL,
    MinimumStock      DECIMAL(18,3) NULL,
    NetSuiteRef       NVARCHAR(60)  NULL,
    IsActive          BIT           NOT NULL CONSTRAINT DF_Inv_Active DEFAULT(1),
    ModifiedAtUtc     DATETIME2(0)  NULL,
    RowVer            ROWVERSION,
    CONSTRAINT FK_Inv_Tenant   FOREIGN KEY (TenantId)          REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_Inv_Supplier FOREIGN KEY (DefaultSupplierId) REFERENCES dbo.Suppliers(SupplierId),
    CONSTRAINT UQ_Inv_Code UNIQUE (TenantId, ItemCode)
);

CREATE TABLE dbo.InventoryCostHistory (
    CostHistId        INT IDENTITY(1,1) CONSTRAINT PK_InvCostHist PRIMARY KEY,
    TenantId          INT           NOT NULL,
    InventoryItemId   INT           NOT NULL,
    UnitCost          DECIMAL(18,2) NOT NULL,
    Currency          CHAR(3)       NOT NULL CONSTRAINT DF_ICH_Ccy DEFAULT('PGK'),
    EffectiveFrom     DATE          NOT NULL,
    Source            NVARCHAR(30)  NULL,       -- ExcelUpload / Manual / PO
    CreatedAtUtc      DATETIME2(0)  NOT NULL CONSTRAINT DF_ICH_At DEFAULT(SYSUTCDATETIME()),
    CONSTRAINT FK_ICH_Tenant FOREIGN KEY (TenantId)        REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_ICH_Item   FOREIGN KEY (InventoryItemId) REFERENCES dbo.InventoryItems(InventoryItemId)
);

------------------------------------------------------------------------------
-- 8. PROCUREMENT: Vendor POs + receipts (no PR)
------------------------------------------------------------------------------
CREATE TABLE dbo.VendorPurchaseOrders (
    VendorPoId        INT IDENTITY(1,1) CONSTRAINT PK_VendorPO PRIMARY KEY,
    TenantId          INT           NOT NULL,
    PoNumber          NVARCHAR(40)  NOT NULL,   -- PO-AP-0000000
    SupplierId        INT           NOT NULL,
    WorkOrderId       INT           NULL,
    PoDate            DATE          NOT NULL,
    Currency          CHAR(3)       NOT NULL CONSTRAINT DF_VPO_Ccy DEFAULT('PGK'),
    FxRate            DECIMAL(18,6) NOT NULL CONSTRAINT DF_VPO_Fx DEFAULT(1),
    ExpectedDelivery  DATE          NULL,
    PartsOrderedDate  DATE          NULL,
    PartsArrivalDate  DATE          NULL,
    Status            NVARCHAR(20)  NOT NULL CONSTRAINT DF_VPO_Status DEFAULT('Ordered'),
    CreatedByUserId   INT           NULL,
    RowVer            ROWVERSION,
    CONSTRAINT FK_VPO_Tenant   FOREIGN KEY (TenantId)    REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_VPO_Supplier FOREIGN KEY (SupplierId)  REFERENCES dbo.Suppliers(SupplierId),
    CONSTRAINT FK_VPO_WO       FOREIGN KEY (WorkOrderId) REFERENCES dbo.WorkOrders(WorkOrderId),
    CONSTRAINT UQ_VPO_Number   UNIQUE (TenantId, PoNumber),
    CONSTRAINT CK_VPO_Status CHECK (Status IN ('Ordered','PartiallyReceived','FullyReceived','Cancelled'))
);

CREATE TABLE dbo.VendorPoLines (
    VendorPoLineId    INT IDENTITY(1,1) CONSTRAINT PK_VendorPOLine PRIMARY KEY,
    TenantId          INT           NOT NULL,
    VendorPoId        INT           NOT NULL,
    QuoteMaterialLineId INT         NULL,       -- links back to the quoted line
    ItemCode          NVARCHAR(60)  NULL,
    Description       NVARCHAR(300) NOT NULL,
    Qty               DECIMAL(18,3) NOT NULL,
    ActualUnitCost    DECIMAL(18,2) NOT NULL CONSTRAINT DF_VPOL_Cost DEFAULT(0),
    QtyReceived       DECIMAL(18,3) NOT NULL CONSTRAINT DF_VPOL_Recv DEFAULT(0),
    CONSTRAINT FK_VPOL_Tenant FOREIGN KEY (TenantId)   REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_VPOL_PO     FOREIGN KEY (VendorPoId) REFERENCES dbo.VendorPurchaseOrders(VendorPoId),
    CONSTRAINT FK_VPOL_QM     FOREIGN KEY (QuoteMaterialLineId) REFERENCES dbo.QuoteMaterialLines(MaterialLineId)
);

------------------------------------------------------------------------------
-- 9. MATERIAL REQUISITION SLIP (MRS) - parts/consumables issue
------------------------------------------------------------------------------
CREATE TABLE dbo.MaterialRequisitions (
    MrsId             INT IDENTITY(1,1) CONSTRAINT PK_MRS PRIMARY KEY,
    TenantId          INT           NOT NULL,
    MrsNumber         NVARCHAR(40)  NOT NULL,   -- MRS-AP-000000
    WorkOrderId       INT           NOT NULL,
    TravelerStepId    INT           NULL,       -- which repair stage consumed it
    IssuedByUserId    INT           NULL,
    IssuedAtUtc       DATETIME2(0)  NOT NULL CONSTRAINT DF_MRS_At DEFAULT(SYSUTCDATETIME()),
    RowVer            ROWVERSION,
    CONSTRAINT FK_MRS_Tenant FOREIGN KEY (TenantId)    REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_MRS_WO     FOREIGN KEY (WorkOrderId) REFERENCES dbo.WorkOrders(WorkOrderId),
    CONSTRAINT UQ_MRS_Number UNIQUE (TenantId, MrsNumber)
);

CREATE TABLE dbo.MaterialRequisitionLines (
    MrsLineId         INT IDENTITY(1,1) CONSTRAINT PK_MRSLine PRIMARY KEY,
    TenantId          INT           NOT NULL,
    MrsId             INT           NOT NULL,
    InventoryItemId   INT           NULL,
    Description       NVARCHAR(300) NOT NULL,
    QtyIssued         DECIMAL(18,3) NOT NULL,
    UnitCost          DECIMAL(18,2) NOT NULL CONSTRAINT DF_MRSL_Cost DEFAULT(0),
    CONSTRAINT FK_MRSL_Tenant FOREIGN KEY (TenantId) REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_MRSL_MRS    FOREIGN KEY (MrsId)    REFERENCES dbo.MaterialRequisitions(MrsId),
    CONSTRAINT FK_MRSL_Item   FOREIGN KEY (InventoryItemId) REFERENCES dbo.InventoryItems(InventoryItemId)
);

------------------------------------------------------------------------------
-- 10. WO TRAVELER STEPS (per-stage sign-off + hold point)
------------------------------------------------------------------------------
CREATE TABLE dbo.WOTravelerSteps (
    TravelerStepId    INT IDENTITY(1,1) CONSTRAINT PK_Traveler PRIMARY KEY,
    TenantId          INT           NOT NULL,
    WorkOrderId       INT           NOT NULL,
    StageName         NVARCHAR(80)  NOT NULL,   -- Machining, Welding, ...
    SortOrder         INT           NOT NULL CONSTRAINT DF_TS_Sort DEFAULT(0),
    TimeInUtc         DATETIME2(0)  NULL,
    TimeOutUtc        DATETIME2(0)  NULL,
    TechnicianUserId  INT           NULL,
    SectionLeadSignedBy INT         NULL,       -- hold point check
    QualitySignedBy   INT           NULL,       -- hold point verify
    HoldPointCleared  BIT           NOT NULL CONSTRAINT DF_TS_Hold DEFAULT(0),
    Note              NVARCHAR(400) NULL,
    RowVer            ROWVERSION,
    CONSTRAINT FK_TS_Tenant FOREIGN KEY (TenantId)    REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_TS_WO     FOREIGN KEY (WorkOrderId) REFERENCES dbo.WorkOrders(WorkOrderId)
);

------------------------------------------------------------------------------
-- 11. DOCUMENTS / ATTACHMENTS (CRR, DAR, QC cert, photos, etc.)
------------------------------------------------------------------------------
CREATE TABLE dbo.Documents (
    DocumentId        INT IDENTITY(1,1) CONSTRAINT PK_Documents PRIMARY KEY,
    TenantId          INT           NOT NULL,
    WorkOrderId       INT           NOT NULL,
    DocType           NVARCHAR(20)  NOT NULL,   -- CRR, DAR, QC, PHOTO, OTHER
    DocNumber         NVARCHAR(40)  NULL,
    FileName          NVARCHAR(260) NULL,
    StoragePath       NVARCHAR(500) NULL,       -- blob URL
    UploadedByUserId  INT           NULL,
    UploadedAtUtc     DATETIME2(0)  NOT NULL CONSTRAINT DF_Doc_At DEFAULT(SYSUTCDATETIME()),
    CONSTRAINT FK_Doc_Tenant FOREIGN KEY (TenantId)    REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_Doc_WO     FOREIGN KEY (WorkOrderId) REFERENCES dbo.WorkOrders(WorkOrderId)
);

------------------------------------------------------------------------------
-- 12. INVOICES + DELIVERY NOTES
------------------------------------------------------------------------------
CREATE TABLE dbo.Invoices (
    InvoiceId         INT IDENTITY(1,1) CONSTRAINT PK_Invoices PRIMARY KEY,
    TenantId          INT           NOT NULL,
    WorkOrderId       INT           NOT NULL,
    InvoiceNumber     NVARCHAR(40)  NOT NULL,   -- INV-AP-0000000
    InvoiceDate       DATE          NOT NULL,
    Currency          CHAR(3)       NOT NULL CONSTRAINT DF_Inv2_Ccy DEFAULT('PGK'),
    SubTotal          DECIMAL(18,2) NOT NULL,
    GstAmount         DECIMAL(18,2) NOT NULL,
    InvoiceAmount     DECIMAL(18,2) NOT NULL,
    IssuedByUserId    INT           NULL,
    RowVer            ROWVERSION,
    CONSTRAINT FK_Invc_Tenant FOREIGN KEY (TenantId)    REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_Invc_WO     FOREIGN KEY (WorkOrderId) REFERENCES dbo.WorkOrders(WorkOrderId),
    CONSTRAINT UQ_Invc_Number UNIQUE (TenantId, InvoiceNumber)
);

CREATE TABLE dbo.DeliveryNotes (
    DeliveryNoteId    INT IDENTITY(1,1) CONSTRAINT PK_DN PRIMARY KEY,
    TenantId          INT           NOT NULL,
    WorkOrderId       INT           NOT NULL,
    InvoiceId         INT           NULL,
    DnNumber          NVARCHAR(40)  NOT NULL,   -- DN-AP-000000
    DnDate            DATE          NOT NULL,
    ReceivedBy        NVARCHAR(150) NULL,       -- customer/courier signer
    ReleasedByUserId  INT           NULL,       -- Gate 3b
    ReleasedAtUtc     DATETIME2(0)  NULL,
    RowVer            ROWVERSION,
    CONSTRAINT FK_DN_Tenant  FOREIGN KEY (TenantId)    REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT FK_DN_WO      FOREIGN KEY (WorkOrderId) REFERENCES dbo.WorkOrders(WorkOrderId),
    CONSTRAINT FK_DN_Invoice FOREIGN KEY (InvoiceId)   REFERENCES dbo.Invoices(InvoiceId),
    CONSTRAINT UQ_DN_Number  UNIQUE (TenantId, DnNumber)
);

------------------------------------------------------------------------------
-- 13. AUDIT LOG (append-only)
------------------------------------------------------------------------------
CREATE TABLE dbo.AuditLog (
    AuditId           BIGINT IDENTITY(1,1) CONSTRAINT PK_AuditLog PRIMARY KEY,
    TenantId          INT           NULL,
    UserId            INT           NULL,
    ActionCode        NVARCHAR(60)  NOT NULL,
    EntityName        NVARCHAR(60)  NULL,
    EntityId          NVARCHAR(60)  NULL,
    BeforeJson        NVARCHAR(MAX) NULL,
    AfterJson         NVARCHAR(MAX) NULL,
    AtUtc             DATETIME2(0)  NOT NULL CONSTRAINT DF_Audit_At DEFAULT(SYSUTCDATETIME())
);
GO

------------------------------------------------------------------------------
-- 14. HELPFUL INDEXES
------------------------------------------------------------------------------
CREATE INDEX IX_WO_Tenant_Status   ON dbo.WorkOrders(TenantId, Status);
CREATE INDEX IX_Quotes_WO          ON dbo.Quotes(TenantId, WorkOrderId);
CREATE INDEX IX_QMat_Quote         ON dbo.QuoteMaterialLines(TenantId, QuoteId);
CREATE INDEX IX_QLab_Quote         ON dbo.QuoteLabourLines(TenantId, QuoteId);
CREATE INDEX IX_Inv_Tenant_Code    ON dbo.InventoryItems(TenantId, ItemCode);
CREATE INDEX IX_VPO_Tenant_Status  ON dbo.VendorPurchaseOrders(TenantId, Status);
CREATE INDEX IX_Traveler_WO        ON dbo.WOTravelerSteps(TenantId, WorkOrderId);
CREATE INDEX IX_Audit_Tenant_At    ON dbo.AuditLog(TenantId, AtUtc);
GO

------------------------------------------------------------------------------
-- 15. SEED: the 11 operational roles + 2 system roles
------------------------------------------------------------------------------
INSERT INTO dbo.Roles (RoleCode, RoleName, IsSystemRole) VALUES
 ('STORE','Storeman / Receiving',0),
 ('WA','Workshop Assistant',0),
 ('QUAL','Quality & Inspection',0),
 ('PROD','Production Technician',0),
 ('WM','Workshop Manager',0),
 ('SALES','Sales / Estimating',0),
 ('WHM','Warehouse Manager',0),
 ('PROC','Procurement Officer',0),
 ('OPS','Operations Director',0),
 ('ACCT','Accounting',0),
 ('DISP','Warehouse - Dispatch',0),
 ('ADMIN','Tenant Administrator',1),
 ('PROV','Provider Super-Administrator',1);
GO

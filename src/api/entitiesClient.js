import localClient from './localClient';

const NUMERIC_FIELDS = new Set([
  "net_pay",
  "total_income",
  "total_deductions",
  "salary",
  "amount",
  "days_taken",
  "days_pending",
  "total_entitled_days",
  "hours",
  "minutes",
  "quantity",
  "price",
  "subtotal",
  "total",
  "percentage"
]);

const normalizeNumbers = (obj) => {

  if (Array.isArray(obj)) {
    return obj.map(normalizeNumbers);
  }

  if (obj !== null && typeof obj === "object") {

    const newObj = {};

    for (const key in obj) {

      let value = obj[key];

      if (value === null || value === undefined) {
        newObj[key] = value;
        continue;
      }

      if (
        typeof value === "string" &&
        NUMERIC_FIELDS.has(key)
      ) {
        const num = Number(value);

        newObj[key] = isNaN(num) ? value : num;
        continue;
      }

      newObj[key] = normalizeNumbers(value);
    }

    return newObj;
  }

  return obj;
};

const createEntityAPI = (endpoint) => ({
  list: async (sort = '-created_date') => {
    const response = await localClient.get(`${endpoint}?sort=${sort}`);
    // return response.data;
    return normalizeNumbers(response.data);
  },

  filter: async (filters, sort = '-created_date') => {
    const response = await localClient.post(`${endpoint}/filter?sort=${sort}`, filters);
    // return response.data;
    return normalizeNumbers(response.data);
  },

  get: async (id) => {
    const response = await localClient.get(`${endpoint}/${id}`);
    // return response.data;
    return normalizeNumbers(response.data);
  },

  create: async (data) => {
    const response = await localClient.post(endpoint, data);
    // return response.data;
    return normalizeNumbers(response.data);
  },

  update: async (id, data) => {
    const response = await localClient.put(`${endpoint}/${id}`, data);
    // return response.data;
    return normalizeNumbers(response.data);
  },

  delete: async (id) => {
    const response = await localClient.delete(`${endpoint}/${id}`);
    // return response.data;
    return normalizeNumbers(response.data);
  }
});

export const entitiesAPI = {
  Employee: createEntityAPI('/api/employees'),
  Position: createEntityAPI('/api/master-data/positions'),
  Department: createEntityAPI('/api/master-data/departments'),
  Bank: createEntityAPI('/api/master-data/banks'),
  Site: createEntityAPI('/api/master-data/sites'),
  AFP: createEntityAPI('/api/master-data/afps'),
  Profession: createEntityAPI('/api/master-data/professions'),
  Ubigeo: createEntityAPI('/api/master-data/ubigeos'),
  // Holiday: createEntityAPI('/api/master-data/holidays'),
  // Role: createEntityAPI('/api/master-data/roles'),
  Holiday: createEntityAPI('/api/holidays'),
  Role: createEntityAPI('/api/roles'),
  UserRole: createEntityAPI('/api/users/roles'),
  EmployeeChangeLog: createEntityAPI('/api/employees/changelog'),
  Contract: createEntityAPI('/api/contracts'),
  ContractTemplate: createEntityAPI('/api/contracts/templates'),
  ContractClause: createEntityAPI('/api/contracts/clauses'),
  ContractRenewalRule: createEntityAPI('/api/contracts/renewal-rules'),
  AttendanceRecord: createEntityAPI('/api/attendance/records'),
  AttendanceIncident: createEntityAPI('/api/attendance/incidents'),
  OvertimeAlert: createEntityAPI('/api/attendance/overtime-alerts'),
  WorkSchedule: createEntityAPI('/api/attendance/schedules'),
  VacationRequest: createEntityAPI('/api/vacations/requests'),
  VacationBalance: createEntityAPI('/api/vacations/balances'),
  Payslip: createEntityAPI('/api/payroll/payslips'),
  PayslipTemplate: createEntityAPI('/api/payroll/templates'),
  PayrollConcept: createEntityAPI('/api/payroll/concepts'),
  Certificate: createEntityAPI('/api/certificates'),
  Notification: createEntityAPI('/api/notifications'),
  CompanyInfo: createEntityAPI('/api/company/info'),
  CostCenter: createEntityAPI('/api/cost-centers'),
  CostCenterCategory: createEntityAPI('/api/cost-center-categories'),
  CostCenterAssignment: createEntityAPI('/api/cost-center-assignments'),
  CostCenterChangeLog: createEntityAPI('/api/cost-center-changelogs'),
  DatabaseConnection: createEntityAPI('/api/database/connections'),
  SyncLog: createEntityAPI('/api/sync/logs'),
  SeguroVidaLey: createEntityAPI('/api/master-data/segurovidaley'),
  UIT: createEntityAPI('/api/master-data/uits'),
  AccountingAccount: createEntityAPI('/api/master-data/accountingaccounts'),
  RMV: createEntityAPI('/api/master-data/rmvs'),
  User: createEntityAPI('/api/users'),
  LoanType: createEntityAPI('/api/payroll/loan-types'),
  Loan: createEntityAPI('/api/payroll/loans'),
  LoanInstallment: createEntityAPI('/api/payroll/loan-installments'),
  Derechohabiente: createEntityAPI('/api/derechohabientes'),
};

export default entitiesAPI;

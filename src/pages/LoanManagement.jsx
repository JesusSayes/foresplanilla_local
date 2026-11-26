import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { 
  DollarSign, Plus, Edit, Trash2, CheckCircle, XCircle, 
  AlertCircle, Search, Calendar, Users, Check, ChevronsUpDown
} from "lucide-react";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { format, addMonths } from "date-fns";
import { es } from "date-fns/locale";
import PermissionGuard from "../components/PermissionGuard";
import LoanInstallmentsEditor from "@/components/loans/LoanInstallmentsEditor";
import LoanConceptSelect from "@/components/loans/LoanConceptSelect";
import { MAX_LOAN_INSTALLMENTS } from "@/lib/loanPayroll";
import {
  DEBT_ORIGINS,
  DEBT_ORIGIN_PURCHASE,
  DISBURSEMENT_MEDIUMS,
  CASH_MEDIUM,
  hasDisbursementData,
  hasPendingDisbursement,
  isDebtWithoutDelivery,
  disbursementMeansLabel,
} from "@/lib/loanDisbursement";

// Entidades habituales para sugerir al registrar la entrega del dinero.
const BANK_ENTITIES = [
  "BBVA", "BCP", "Interbank", "Scotiabank", "Banco de la Nación",
  "Caja Arequipa", "Caja Huancayo", "Caja Piura", "Caja Cusco",
];

// Genera cuotas iguales a partir del monto total y el número de cuotas.
// Distribuye el residuo de centavos para que la suma coincida exactamente con el total.
const buildEvenInstallments = (amount, count) => {
  const total = parseFloat(amount);
  const n = parseInt(count);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(n) || n <= 0) return [];
  const cents = Math.round(total * 100);
  const base = Math.floor(cents / n);
  const remainder = cents - base * n;
  return Array.from({ length: n }, (_, i) =>
    ((base + (i < remainder ? 1 : 0)) / 100).toFixed(2)
  );
};

// Datos del formulario. El origen de la deuda define si existió entrega de dinero;
// el desembolso es independiente del inicio de descuentos y no se deduce de la
// aprobación ni de la creación.
const emptyLoanForm = () => ({
  employee_id: "",
  loan_type_id: "",
  amount: "",
  total_installments: "",
  start_date: format(new Date(), "yyyy-MM-dd"),
  debt_origin: "",
  debt_concept: "",
  supporting_document: "",
  disbursement_date: "",
  disbursement_medium: "",
  disbursement_entity: "",
  disbursement_reference: "",
  disbursement_confirmed: false,
  disbursement_confirmed_date: "",
  disbursement_concept_id: "",
  installment_concept_id: "",
  purchase_concept_id: "",
  notes: "",
});

// Fecha de calendario estricta (YYYY-MM-DD) sin conversiones de zona horaria.
const fmtDate = (value) => {
  if (!value) return "—";
  const [y, m, d] = String(value).slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : "—";
};

export default function LoanManagement() {
  const [currentUser, setCurrentUser] = useState(null);
  const [employee, setEmployee] = useState(null);
  const [showLoanForm, setShowLoanForm] = useState(false);
  const [editingLoan, setEditingLoan] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [openEmployeeCombobox, setOpenEmployeeCombobox] = useState(false);
  const [installmentAmounts, setInstallmentAmounts] = useState([]);
  const [formError, setFormError] = useState("");
  const [loanFormData, setLoanFormData] = useState(emptyLoanForm());
  const [initialInstallmentAmounts, setInitialInstallmentAmounts] = useState([]);

  const queryClient = useQueryClient();

  useEffect(() => {
    const loadUserData = async () => {
      try {
        const user = await base44.auth.me();
        setCurrentUser(user);

        const employees = await base44.entities.Employee.filter({ 
          work_email: user.email 
        });
        
        if (employees && employees.length > 0) {
          setEmployee(employees[0]);
        }
      } catch (error) {
        console.error("Error loading user:", error);
      }
    };

    loadUserData();
  }, []);

  const { data: allEmployees = [] } = useQuery({
    queryKey: ["allEmployees"],
    queryFn: async () => {
      return await base44.entities.Employee.filter({ status: "Activo" });
    },
  });

  const { data: loanTypes = [] } = useQuery({
    queryKey: ["loanTypes"],
    queryFn: async () => {
      const types = await base44.entities.LoanType.list("name");
      if (types.length === 0) {
        // Crear tipos por defecto
        await base44.entities.LoanType.bulkCreate([
          { name: "Personal", description: "Préstamo personal" },
          { name: "Escolar", description: "Préstamo escolar" },
          { name: "Vacaciones", description: "Préstamo vacacional" }
        ]);
        return await base44.entities.LoanType.list("name");
      }
      return types;
    },
  });

  // Catálogo de conceptos: las asociaciones de préstamos se guardan por ID.
  const { data: conceptCatalog = [] } = useQuery({
    queryKey: ["payrollConceptCatalog"],
    queryFn: async () => {
      const res = await base44.entities.PayrollConcept.list();
      return Array.isArray(res) ? res : (res?.items || []);
    },
    staleTime: 0,
  });

  const updateLoanTypeConceptsMutation = useMutation({
    mutationFn: async ({ id, data }) => base44.entities.LoanType.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries(["loanTypes"]);
      toast.success("Conceptos del tipo de préstamo actualizados");
    },
    onError: () => toast.error("No se pudo actualizar el tipo de préstamo"),
  });

  const { data: loans = [] } = useQuery({
    queryKey: ["loans"],
    queryFn: async () => {
      return await base44.entities.Loan.list("-created_date");
    },
  });

  const { data: installments = [] } = useQuery({
    queryKey: ["loanInstallments"],
    queryFn: async () => {
      return await base44.entities.LoanInstallment.list("-created_date");
    },
  });

  // Boletas que incorporaron el desembolso de cada préstamo: dan trazabilidad y
  // permiten proteger los datos que alterarían un importe histórico.
  const linkedPayslipIds = loans.map(l => l.disbursement_payslip_id).filter(Boolean).sort();
  const { data: linkedPayslips = [] } = useQuery({
    queryKey: ["loanDisbursementPayslips", linkedPayslipIds.join(",")],
    queryFn: async () => {
      const found = await Promise.all(linkedPayslipIds.map(id => base44.entities.Payslip.get(id)));
      return found.filter(Boolean);
    },
    enabled: linkedPayslipIds.length > 0,
  });

  const linkedPayslipOf = (loan) =>
    loan?.disbursement_payslip_id
      ? linkedPayslips.find(p => p.id === loan.disbursement_payslip_id) || null
      : null;

  const createLoanMutation = useMutation({
    mutationFn: async (data) => {
      // installment_amounts solo sirve para crear las cuotas, no se guarda en el préstamo.
      const { installment_amounts, ...loanFields } = data;
      const monthlyAmount = parseFloat(data.amount) / parseInt(data.total_installments);
      const startDate = new Date(data.start_date);
      const endDate = addMonths(startDate, parseInt(data.total_installments) - 1);

      const loanData = {
        ...loanFields,
        amount: parseFloat(data.amount),
        total_installments: parseInt(data.total_installments),
        monthly_amount: monthlyAmount,
        end_date: format(endDate, "yyyy-MM-dd"),
        approved_by: currentUser.email,
        approval_date: format(new Date(), "yyyy-MM-dd"),
        status: "Activo",
      };

      const loan = await base44.entities.Loan.create(loanData);

      // Crear las cuotas mensuales con el monto definido (editable) de cada cuota
      const installmentsToCreate = [];
      for (let i = 0; i < parseInt(data.total_installments); i++) {
        const installmentDate = addMonths(startDate, i);
        installmentsToCreate.push({
          loan_id: loan.id,
          month: installmentDate.getMonth() + 1,
          year: installmentDate.getFullYear(),
          amount: data.installment_amounts?.[i] ?? monthlyAmount,
          status: "Pendiente",
        });
      }

      await base44.entities.LoanInstallment.bulkCreate(installmentsToCreate);

      return loan;
    },
    onSuccess: () => {
      queryClient.invalidateQueries(["loans"]);
      queryClient.invalidateQueries(["loanInstallments"]);
      toast.success("Préstamo registrado correctamente");
      // Cerrar modal inmediatamente
      setShowLoanForm(false);
      setEditingLoan(null);
      setInstallmentAmounts([]);
      setFormError("");
      setLoanFormData(emptyLoanForm());
      setInitialInstallmentAmounts([]);
    },
    onError: (error) => {
      console.error("Error al registrar préstamo:", error);
      toast.error("Error al registrar el préstamo");
    },
  });

  const updateLoanMutation = useMutation({
    mutationFn: async ({ id, data, regenerateInstallments = true }) => {
      const { installment_amounts, ...loanFields } = data;
      const monthlyAmount = parseFloat(data.amount) / parseInt(data.total_installments);
      const startDate = new Date(data.start_date);
      const endDate = addMonths(startDate, parseInt(data.total_installments) - 1);

      const loanData = {
        ...loanFields,
        amount: parseFloat(data.amount),
        total_installments: parseInt(data.total_installments),
        monthly_amount: monthlyAmount,
        end_date: format(endDate, "yyyy-MM-dd"),
      };

      // Actualizar préstamo
      const loan = await base44.entities.Loan.update(id, loanData);

      // La edición de datos del desembolso (o de notas) no regenera cuotas: solo se
      // rehacen las pendientes cuando cambió el cronograma o sus montos.
      if (!regenerateInstallments) return loan;

      // Eliminar cuotas pendientes antiguas
      const existingInstallments = installments.filter(i => i.loan_id === id && i.status === "Pendiente");
      await Promise.all(existingInstallments.map(i => base44.entities.LoanInstallment.delete(i.id)));

      // Crear nuevas cuotas pendientes con el monto definido (editable) de cada cuota
      const installmentsToCreate = [];
      for (let i = 0; i < parseInt(data.total_installments); i++) {
        const installmentDate = addMonths(startDate, i);
        installmentsToCreate.push({
          loan_id: loan.id,
          month: installmentDate.getMonth() + 1,
          year: installmentDate.getFullYear(),
          amount: data.installment_amounts?.[i] ?? monthlyAmount,
          status: "Pendiente",
        });
      }

      await base44.entities.LoanInstallment.bulkCreate(installmentsToCreate);

      return loan;
    },
    onSuccess: () => {
      queryClient.invalidateQueries(["loans"]);
      queryClient.invalidateQueries(["loanInstallments"]);
      toast.success("Préstamo actualizado correctamente");
      // Cerrar modal inmediatamente
      setShowLoanForm(false);
      setEditingLoan(null);
      setInstallmentAmounts([]);
      setFormError("");
      setLoanFormData(emptyLoanForm());
      setInitialInstallmentAmounts([]);
    },
    onError: (error) => {
      console.error("Error al actualizar préstamo:", error);
      toast.error("Error al actualizar el préstamo");
    },
  });

  // Eliminación LÓGICA: el préstamo y sus cuotas se conservan en la base de datos.
  // Solo se marcan como eliminados para que no se muestren ni se descuenten en planilla.
  const deleteLoanMutation = useMutation({
    mutationFn: async (loan) => {
      await base44.entities.Loan.update(loan.id, {
        is_deleted: true,
        deleted_at: new Date().toISOString(),
        deleted_by: currentUser?.email || "",
      });

      // Las cuotas pendientes se anulan (no se borran): quedan como "Omitido".
      const pendingInstallments = installments.filter(i => i.loan_id === loan.id && i.status === "Pendiente");
      if (pendingInstallments.length > 0) {
        await base44.entities.LoanInstallment.bulkUpdate(
          pendingInstallments.map(i => ({ id: i.id, status: "Omitido" }))
        );
      }

      return loan;
    },
    onSuccess: () => {
      queryClient.invalidateQueries(["loans"]);
      queryClient.invalidateQueries(["loanInstallments"]);
      toast.success("Préstamo eliminado correctamente (eliminación lógica: el registro se conserva)");
    },
    onError: () => {
      toast.error("Error al eliminar el préstamo");
    },
  });

  const handleAmountChange = (value) => {
    setFormError("");
    setLoanFormData({ ...loanFormData, amount: value });
    setInstallmentAmounts(buildEvenInstallments(value, loanFormData.total_installments));
  };

  const handleInstallmentsCountChange = (value) => {
    setFormError("");
    // Tope máximo de cuotas: 12 meses. El excedente se recorta automáticamente.
    const digits = String(value).replace(/\D/g, "");
    const capped = digits === "" ? "" : String(Math.min(MAX_LOAN_INSTALLMENTS, parseInt(digits, 10)));
    setLoanFormData({ ...loanFormData, total_installments: capped });
    setInstallmentAmounts(buildEvenInstallments(loanFormData.amount, capped));
  };

  const handleInstallmentAmountChange = (index, value) => {
    setFormError("");
    setInstallmentAmounts(prev => prev.map((v, i) => (i === index ? value : v)));
  };

  // Monto total del préstamo y suma (no editable) de las cuotas definidas
  const totalLoanAmount = parseFloat(loanFormData.amount) || 0;
  const installmentsSum = installmentAmounts.reduce((s, v) => s + (parseFloat(v) || 0), 0);
  const installmentsMatchTotal = Math.abs(installmentsSum - totalLoanAmount) < 0.005;

  // Boleta que ya incorporó el desembolso del préstamo en edición. Si está aprobada
  // o pagada, sus datos quedan protegidos para no alterar un importe histórico.
  const editingLinkedPayslip = editingLoan ? linkedPayslipOf(editingLoan) : null;
  const disbursementLocked = Boolean(editingLinkedPayslip && editingLinkedPayslip.status !== "Calculada");
  // Deuda sin entrega de dinero (compra de bien o servicio): no lleva desembolso.
  const isPurchaseOrigin = loanFormData.debt_origin === DEBT_ORIGIN_PURCHASE;
  // Conceptos asociados que faltan para que la operación se refleje en planilla.
  const missingLoanConcepts = [];
  if (!isPurchaseOrigin && !loanFormData.disbursement_concept_id) {
    missingLoanConcepts.push("Falta el concepto de entrega del capital: la boleta no podrá mostrar el ingreso.");
  }
  if (!loanFormData.installment_concept_id) {
    missingLoanConcepts.push("Falta el concepto de cuota: las cuotas no se descontarán en planilla.");
  }
  if (isPurchaseOrigin && !loanFormData.purchase_concept_id) {
    missingLoanConcepts.push("Falta el concepto de descuento por compra: la deuda no se descontará.");
  }
  // Registro anterior con modalidad histórica y sin medio registrado.
  const isLegacyLoan = Boolean(editingLoan?.disbursement_method) && !editingLoan?.disbursement_medium;

  const handleSubmit = () => {
    setFormError("");

    // Validaciones específicas con mensajes orientativos (alerta dentro del modal)
    if (!loanFormData.employee_id) {
      return setFormError("Debes seleccionar un empleado.");
    }

    if (!loanFormData.loan_type_id) {
      return setFormError("Debes seleccionar el tipo de préstamo (Personal, Escolar o Vacaciones).");
    }

    if (!loanFormData.amount) {
      return setFormError("Debes ingresar el monto total del préstamo.");
    }

    if (parseFloat(loanFormData.amount) <= 0) {
      return setFormError("El monto del préstamo debe ser mayor a 0.");
    }

    if (!loanFormData.total_installments) {
      return setFormError("Debes ingresar el número de cuotas mensuales.");
    }

    if (parseInt(loanFormData.total_installments) <= 0) {
      return setFormError("El número de cuotas debe ser mayor a 0.");
    }

    if (parseInt(loanFormData.total_installments) > MAX_LOAN_INSTALLMENTS) {
      return setFormError(`El número de cuotas no puede superar ${MAX_LOAN_INSTALLMENTS} (plazo máximo de 12 meses).`);
    }

    if (!loanFormData.start_date) {
      return setFormError("Debes seleccionar la fecha de inicio del descuento.");
    }

    if (installmentAmounts.length !== parseInt(loanFormData.total_installments)) {
      return setFormError("No se pudieron generar las cuotas. Verifica el monto total y el número de cuotas.");
    }

    if (installmentAmounts.some(v => !(parseFloat(v) > 0))) {
      return setFormError("Cada cuota debe tener un monto mayor a 0.");
    }

    if (!installmentsMatchTotal) {
      return setFormError(
        `La suma de las cuotas (S/ ${installmentsSum.toFixed(2)}) no coincide con el monto total del préstamo (S/ ${totalLoanAmount.toFixed(2)}). Diferencia: S/ ${Math.abs(installmentsSum - totalLoanAmount).toFixed(2)}.`
      );
    }

    // Validar que no exista un préstamo activo del mismo tipo para el empleado
    if (!editingLoan) {
      const existingActiveLoan = visibleLoans.find(loan => 
        loan.employee_id === loanFormData.employee_id && 
        loan.loan_type_id === loanFormData.loan_type_id && 
        loan.status === "Activo"
      );

      if (existingActiveLoan) {
        const empName = getEmployeeName(loanFormData.employee_id);
        const typeName = getLoanTypeName(loanFormData.loan_type_id);
        return setFormError(`${empName} ya tiene un préstamo ${typeName} activo. Debe estar pagado o cancelado antes de registrar uno nuevo.`);
      }
    }

    // El origen de la deuda define si existió entrega de dinero. No se deduce de la
    // creación, la aprobación ni del inicio de descuentos.
    if (!editingLoan && !loanFormData.debt_origin) {
      return setFormError("Debes indicar el origen de la deuda: desembolso de dinero o compra de bien o servicio.");
    }

    if (isPurchaseOrigin) {
      // Deuda sin entrega de dinero: solo concepto y sustento documental.
      if (!loanFormData.debt_concept) {
        return setFormError("Debes indicar el concepto de la compra o deuda (ej: compra de puerta).");
      }
      if (!loanFormData.supporting_document) {
        return setFormError("Debes registrar el documento que sustenta la compra (factura, boleta o documento interno).");
      }
    } else if (!editingLoan) {
      // Entrega de dinero: se identifica el medio, la entidad y la referencia.
      if (!loanFormData.disbursement_medium) {
        return setFormError("Debes seleccionar el medio de desembolso (transferencia, depósito, cheque o efectivo).");
      }
      if (!loanFormData.disbursement_date) {
        return setFormError("Debes ingresar la fecha efectiva del desembolso.");
      }
      if (loanFormData.disbursement_medium !== CASH_MEDIUM && !loanFormData.disbursement_entity) {
        return setFormError("Debes indicar la entidad por la que se entregó el dinero (banco o caja).");
      }
      if (loanFormData.disbursement_medium !== CASH_MEDIUM && !loanFormData.disbursement_reference) {
        return setFormError("Debes registrar la referencia o sustento de la entrega (número de operación, cheque o comprobante).");
      }
    }

    // Si el desembolso ya está en una boleta aprobada o pagada, se protege lo que
    // alteraría su importe histórico. El medio, la entidad y la referencia sí se
    // pueden completar: no cambian importes ni período.
    if (editingLoan && disbursementLocked && (
      parseFloat(loanFormData.amount) !== Number(editingLoan.amount) ||
      loanFormData.disbursement_date !== (editingLoan.disbursement_date || "") ||
      (loanFormData.disbursement_method || "") !== (editingLoan.disbursement_method || "")
    )) {
      return setFormError("El desembolso ya figura en una boleta aprobada o pagada: no se puede modificar el monto, la fecha ni la modalidad histórica.");
    }

    const payload = {
      ...loanFormData,
      // La confirmación de la entrega solo existe cuando hubo entrega de dinero.
      disbursement_confirmed: isPurchaseOrigin ? false : Boolean(loanFormData.disbursement_confirmed),
      disbursement_confirmed_date: !isPurchaseOrigin && loanFormData.disbursement_confirmed ? loanFormData.disbursement_confirmed_date : "",
      installment_amounts: installmentAmounts.map(v => parseFloat(v)),
    };

    if (editingLoan) {
      // Cambiar solo los datos del desembolso no regenera cuotas ni altera las aplicadas.
      const scheduleChanged =
        parseFloat(loanFormData.amount) !== Number(editingLoan.amount) ||
        parseInt(loanFormData.total_installments) !== Number(editingLoan.total_installments) ||
        loanFormData.start_date !== editingLoan.start_date ||
        installmentAmounts.join("|") !== initialInstallmentAmounts.join("|");
      updateLoanMutation.mutate({ id: editingLoan.id, data: payload, regenerateInstallments: scheduleChanged });
    } else {
      createLoanMutation.mutate(payload);
    }
  };

  const handleEdit = (loan) => {
    setEditingLoan(loan);
    setLoanFormData({
      employee_id: loan.employee_id,
      loan_type_id: loan.loan_type_id,
      amount: loan.amount.toString(),
      total_installments: loan.total_installments.toString(),
      start_date: loan.start_date,
      debt_origin: loan.debt_origin || "",
      debt_concept: loan.debt_concept || "",
      supporting_document: loan.supporting_document || "",
      disbursement_date: loan.disbursement_date || "",
      disbursement_medium: loan.disbursement_medium || "",
      disbursement_entity: loan.disbursement_entity || "",
      disbursement_reference: loan.disbursement_reference || "",
      // Modalidad histórica: se conserva sin editar para no alterar su tratamiento.
      disbursement_method: loan.disbursement_method || "",
      disbursement_confirmed: Boolean(loan.disbursement_confirmed),
      disbursement_confirmed_date: loan.disbursement_confirmed_date || "",
      disbursement_concept_id: loan.disbursement_concept_id || "",
      installment_concept_id: loan.installment_concept_id || "",
      purchase_concept_id: loan.purchase_concept_id || "",
      notes: loan.notes || "",
    });
    // Precargar las cuotas existentes (pendientes) del préstamo; si no coinciden
    // con el número de cuotas, se vuelven a generar en partes iguales.
    const pendingInstallments = installments
      .filter(i => i.loan_id === loan.id && i.status === "Pendiente")
      .sort((a, b) => (a.year - b.year) || (a.month - b.month));
    const amounts = pendingInstallments.length === parseInt(loan.total_installments)
      ? pendingInstallments.map(i => (i.amount ?? 0).toFixed(2))
      : buildEvenInstallments(loan.amount, loan.total_installments);
    setInstallmentAmounts(amounts);
    setInitialInstallmentAmounts(amounts);
    setFormError("");
    setShowLoanForm(true);
  };

  const handleDelete = (loan) => {
    // Un préstamo con cuotas ya descontadas en planilla no se puede eliminar.
    const paidInstallments = installments.filter(i => i.loan_id === loan.id && i.status === "Aplicado");
    if (paidInstallments.length > 0) {
      toast.error(`No se puede eliminar: el préstamo ya tiene ${paidInstallments.length} cuota(s) pagada(s) en planilla.`);
      return;
    }
    if (confirm("¿Eliminar este préstamo? La eliminación es lógica: el registro se conserva en el sistema, pero deja de estar vigente y sus cuotas no se descuentan.")) {
      deleteLoanMutation.mutate(loan);
    }
  };

  const resetForm = () => {
    setLoanFormData(emptyLoanForm());
    setInstallmentAmounts([]);
    setInitialInstallmentAmounts([]);
    setFormError("");
    setEditingLoan(null);
    setShowLoanForm(false);
  };

  const getEmployeeName = (empId) => {
    const emp = allEmployees.find(e => e.id === empId);
    return emp ? `${emp.first_name} ${emp.last_name}` : "N/A";
  };

  const getLoanTypeName = (typeId) => {
    const type = loanTypes.find(t => t.id === typeId);
    return type ? type.name : "N/A";
  };

  const getLoanInstallments = (loanId) => {
    return installments.filter(i => i.loan_id === loanId);
  };

  // Eliminación lógica: los préstamos eliminados no se muestran ni cuentan.
  const visibleLoans = loans.filter(loan => !loan.is_deleted);

  // Préstamos con entrega de dinero y desembolso sin registrar: se ofrecen para
  // completarlos explícitamente. No se completan solos ni se agrega capital por
  // suposición, y las deudas sin entrega de dinero no aparecen aquí.
  const loansMissingDisbursement = visibleLoans.filter(hasPendingDisbursement);

  const filteredLoans = visibleLoans.filter(loan => {
    const emp = allEmployees.find(e => e.id === loan.employee_id);
    const matchesSearch = emp && (
      emp.first_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      emp.last_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      emp.employee_code.toLowerCase().includes(searchTerm.toLowerCase())
    );
    const matchesStatus = statusFilter === "all" || loan.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const activeLoans = visibleLoans.filter(l => l.status === "Activo");
  const totalActiveAmount = activeLoans.reduce((sum, l) => sum + l.amount, 0);
  const visibleLoanIds = new Set(visibleLoans.map(l => l.id));
  const totalPendingInstallments = installments
    .filter(i => i.status === "Pendiente" && visibleLoanIds.has(i.loan_id)).length;

  if (!employee) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Card><CardContent className="p-8"><p>Cargando...</p></CardContent></Card>
      </div>
    );
  }

  return (
    <PermissionGuard employee={employee} requiredRole="admin">
      <Toaster />
      <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-50">
        <div className="max-w-7xl mx-auto px-6 py-8">
          <div className="mb-8">
            <h1 className="text-4xl font-bold text-slate-900 mb-2">
              Gestión de Préstamos
            </h1>
            <p className="text-slate-600 text-lg">
              Administra préstamos de empleados y descuentos en planilla
            </p>
          </div>

          <div className="flex flex-wrap gap-4 mb-6">
            <div className="flex items-center gap-3 px-4 py-2.5 bg-white rounded-lg border border-slate-200 shadow-sm">
              <DollarSign className="w-5 h-5 text-green-600" />
              <div className="flex items-baseline gap-2">
                <span className="text-xl font-bold text-slate-900">{activeLoans.length}</span>
                <span className="text-sm text-slate-600">Préstamos activos</span>
              </div>
            </div>
            <div className="flex items-center gap-3 px-4 py-2.5 bg-white rounded-lg border border-slate-200 shadow-sm">
              <DollarSign className="w-5 h-5 text-blue-600" />
              <div className="flex items-baseline gap-2">
                <span className="text-xl font-bold text-slate-900">S/ {totalActiveAmount.toFixed(2)}</span>
                <span className="text-sm text-slate-600">Total activo</span>
              </div>
            </div>
            <div className="flex items-center gap-3 px-4 py-2.5 bg-white rounded-lg border border-slate-200 shadow-sm">
              <Calendar className="w-5 h-5 text-orange-600" />
              <div className="flex items-baseline gap-2">
                <span className="text-xl font-bold text-slate-900">{totalPendingInstallments}</span>
                <span className="text-sm text-slate-600">Cuotas pendientes</span>
              </div>
            </div>
          </div>

          {/* Revisión de préstamos sin datos de desembolso */}
          {loansMissingDisbursement.length > 0 && (
            <Card className="mb-6 border-amber-200 bg-amber-50/60 shadow-sm">
              <CardContent className="p-5">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  <div className="flex-1">
                    <p className="font-semibold text-amber-900">
                      {loansMissingDisbursement.length} préstamo(s) con entrega de dinero sin datos de desembolso
                    </p>
                    <p className="text-sm text-amber-800 mt-1">
                      Sus cuotas se siguen descontando normalmente y no se agrega capital al neto.
                      Completa el medio, la entidad, la fecha y la referencia para que la entrega quede sustentada.
                    </p>
                    <div className="mt-3 space-y-2">
                      {loansMissingDisbursement.map(loan => (
                        <div key={loan.id} className="flex items-center justify-between gap-3 bg-white border border-amber-200 rounded-lg px-3 py-2">
                          <div className="text-sm text-slate-700">
                            <span className="font-semibold">{getEmployeeName(loan.employee_id)}</span>
                            <span className="text-slate-500"> · S/ {loan.amount.toFixed(2)} · inicio de descuentos {fmtDate(loan.start_date)}</span>
                          </div>
                          <Button size="sm" variant="outline" onClick={() => handleEdit(loan)}>
                            Completar datos
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Conceptos por tipo de préstamo: se configuran una vez y se heredan */}
          <Card className="border-0 shadow-lg mb-6">
            <CardHeader className="border-b bg-slate-50/50">
              <CardTitle className="text-lg font-bold">Conceptos de préstamos por tipo</CardTitle>
              <p className="text-sm text-slate-600 mt-1">
                Cada tipo hereda estos conceptos a sus préstamos nuevos. Se toman del catálogo de
                Conceptos de Planilla: ningún código está escrito en el sistema.
              </p>
            </CardHeader>
            <CardContent className="p-6 space-y-3">
              {loanTypes.length === 0 ? (
                <p className="text-sm text-slate-500">No hay tipos de préstamo registrados.</p>
              ) : loanTypes.map(type => (
                <div key={type.id} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end border border-slate-200 rounded-lg p-3">
                  <p className="text-sm font-semibold text-slate-900">{type.name}</p>
                  <LoanConceptSelect
                    label="Entrega del capital"
                    conceptType="Ingreso"
                    catalog={conceptCatalog}
                    value={type.disbursement_concept_id}
                    onChange={(v) => updateLoanTypeConceptsMutation.mutate({ id: type.id, data: { disbursement_concept_id: v } })}
                  />
                  <LoanConceptSelect
                    label="Cuota de préstamo"
                    conceptType="Descuento"
                    catalog={conceptCatalog}
                    value={type.installment_concept_id}
                    onChange={(v) => updateLoanTypeConceptsMutation.mutate({ id: type.id, data: { installment_concept_id: v } })}
                  />
                  <LoanConceptSelect
                    label="Descuento por compra"
                    conceptType="Descuento"
                    catalog={conceptCatalog}
                    value={type.purchase_concept_id}
                    onChange={(v) => updateLoanTypeConceptsMutation.mutate({ id: type.id, data: { purchase_concept_id: v } })}
                  />
                </div>
              ))}
            </CardContent>
          </Card>

          <Card className="border-0 shadow-lg mb-6">
            <CardHeader className="border-b bg-slate-50/50">
              <div className="flex items-center justify-between">
                <CardTitle className="text-xl font-bold">Préstamos Registrados</CardTitle>
                <Button
                  onClick={() => { setFormError(""); setShowLoanForm(true); }}
                  className="bg-indigo-600 hover:bg-indigo-700"
                >
                  <Plus className="w-4 h-4 mr-2" />
                  Nuevo Préstamo
                </Button>
              </div>
            </CardHeader>
            <CardContent className="p-6">
              <div className="flex gap-3 mb-6">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-slate-400 w-5 h-5" />
                  <Input
                    placeholder="Buscar empleado..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="pl-10"
                  />
                </div>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="w-48">
                    <SelectValue placeholder="Estado" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos</SelectItem>
                    <SelectItem value="Activo">Activo</SelectItem>
                    <SelectItem value="Pagado">Pagado</SelectItem>
                    <SelectItem value="Cancelado">Cancelado</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-4">
                {filteredLoans.length === 0 ? (
                  <div className="text-center py-12">
                    <DollarSign className="w-16 h-16 text-slate-300 mx-auto mb-4" />
                    <p className="text-slate-600">No hay préstamos registrados</p>
                  </div>
                ) : (
                  filteredLoans.map(loan => {
                    const loanInstallments = getLoanInstallments(loan.id);
                    const paidInstallments = loanInstallments.filter(i => i.status === "Aplicado").length;
                    const progress = (paidInstallments / loan.total_installments) * 100;

                    return (
                      <div 
                        key={loan.id}
                        className="p-4 border border-slate-200 rounded-lg hover:shadow-md transition-all"
                      >
                        <div className="flex items-start justify-between mb-3">
                          <div className="flex-1">
                            <div className="flex items-center gap-3 mb-2">
                              <h4 className="font-bold text-slate-900 text-lg">
                                {getEmployeeName(loan.employee_id)}
                              </h4>
                              <Badge className={
                                loan.status === "Activo" ? "bg-green-100 text-green-700" :
                                loan.status === "Pagado" ? "bg-blue-100 text-blue-700" :
                                "bg-red-100 text-red-700"
                              }>
                                {loan.status}
                              </Badge>
                              <Badge className="bg-purple-100 text-purple-700">
                                {getLoanTypeName(loan.loan_type_id)}
                              </Badge>
                            </div>
                            <div className="grid grid-cols-4 gap-4 text-sm">
                              <div>
                                <p className="text-slate-600">Capital Prestado</p>
                                <p className="font-semibold text-slate-900">S/ {loan.amount.toFixed(2)}</p>
                              </div>
                              <div>
                                <p className="text-slate-600">Cuota Mensual</p>
                                <p className="font-semibold text-slate-900">S/ {loan.monthly_amount.toFixed(2)}</p>
                              </div>
                              <div>
                                <p className="text-slate-600">Cuotas</p>
                                <p className="font-semibold text-slate-900">{paidInstallments} / {loan.total_installments}</p>
                              </div>
                              <div>
                                <p className="text-slate-600">Inicio descuentos</p>
                                <p className="font-semibold text-slate-900">{fmtDate(loan.start_date)}</p>
                              </div>
                            </div>
                          </div>
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => handleEdit(loan)}
                            >
                              <Edit className="w-4 h-4" />
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-red-600 border-red-200 hover:bg-red-50"
                              onClick={() => handleDelete(loan)}
                              disabled={paidInstallments > 0}
                              title={paidInstallments > 0
                                ? "No se puede eliminar: el préstamo ya tiene cuotas pagadas en planilla"
                                : "Eliminar préstamo"}
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </div>

                        <div className="mt-3">
                          <div className="flex items-center justify-between text-xs text-slate-600 mb-1">
                            <span>Progreso de pago</span>
                            <span>{progress.toFixed(0)}%</span>
                          </div>
                          <div className="w-full bg-slate-200 rounded-full h-2">
                            <div 
                              className="bg-green-600 h-2 rounded-full transition-all"
                              style={{ width: `${progress}%` }}
                            />
                          </div>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                          {isDebtWithoutDelivery(loan) ? (
                            <>
                              <Badge className="bg-slate-100 text-slate-700">No aplica: operación sin entrega de dinero</Badge>
                              {loan.debt_concept && (
                                <Badge variant="outline" className="bg-white">{loan.debt_concept}</Badge>
                              )}
                              {loan.supporting_document && (
                                <Badge variant="outline" className="bg-white">Doc. {loan.supporting_document}</Badge>
                              )}
                            </>
                          ) : hasDisbursementData(loan) ? (
                            <>
                              <Badge variant="outline" className="bg-white">Desembolso: {fmtDate(loan.disbursement_date)}</Badge>
                              <Badge variant="outline" className="bg-white">
                                {disbursementMeansLabel({
                                  medium: loan.disbursement_medium,
                                  method: loan.disbursement_method,
                                  entity: loan.disbursement_entity,
                                }) || "medio sin registrar"}
                              </Badge>
                              {loan.disbursement_reference && (
                                <Badge variant="outline" className="bg-white">Ref. {loan.disbursement_reference}</Badge>
                              )}
                              {loan.disbursement_confirmed ? (
                                <Badge className="bg-emerald-100 text-emerald-700">
                                  Entrega confirmada{loan.disbursement_confirmed_date ? ` · ${fmtDate(loan.disbursement_confirmed_date)}` : ""}
                                </Badge>
                              ) : (
                                <Badge className="bg-amber-100 text-amber-700">Entrega por confirmar</Badge>
                              )}
                            </>
                          ) : (
                            <Badge className="bg-amber-100 text-amber-700">Desembolso pendiente de registrar</Badge>
                          )}
                          {linkedPayslipOf(loan) && (
                            <Badge className="bg-blue-100 text-blue-700">
                              En boleta {linkedPayslipOf(loan).period || `${linkedPayslipOf(loan).month}/${linkedPayslipOf(loan).year}`} · {linkedPayslipOf(loan).status}
                            </Badge>
                          )}
                          {(!loan.installment_concept_id || (!isDebtWithoutDelivery(loan) && !loan.disbursement_concept_id)) && (
                            <Badge className="bg-amber-100 text-amber-700">Conceptos sin asociar</Badge>
                          )}
                        </div>

                        {paidInstallments > 0 && (
                          <p className="text-xs text-red-600 mt-3 flex items-center gap-1.5">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            Con {paidInstallments} cuota(s) pagada(s): este préstamo ya no se puede eliminar.
                          </p>
                        )}

                        {loan.notes && (
                          <p className="text-sm text-slate-600 mt-3 p-2 bg-slate-50 rounded">
                            {loan.notes}
                          </p>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Loan Form Modal */}
        {showLoanForm && (
          <div 
            className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-40 p-6"
            onClick={resetForm}
          >
            <Card 
              className="max-w-2xl w-full max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <CardHeader className="border-b">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-xl font-bold">
                    {editingLoan ? "Editar Préstamo" : "Nuevo Préstamo"}
                  </CardTitle>
                  <Button 
                    variant="ghost" 
                    size="icon"
                    onClick={resetForm}
                  >
                    ✕
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="p-6">
                {formError && (
                  <div className="mb-5 flex items-center justify-center gap-2 bg-red-50 border border-red-300 rounded-lg px-4 py-3">
                    <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
                    <p className="text-sm font-medium text-red-700 text-center">{formError}</p>
                  </div>
                )}
                <div className="space-y-6">
                  <div>
                    <label className="block text-sm font-semibold text-slate-900 mb-2">
                      Empleado *
                    </label>
                    <Popover open={openEmployeeCombobox} onOpenChange={setOpenEmployeeCombobox}>
                      <PopoverTrigger asChild>
                        <Button
                          variant="outline"
                          role="combobox"
                          aria-expanded={openEmployeeCombobox}
                          className="w-full justify-between"
                        >
                          {loanFormData.employee_id ? 
                            (() => {
                              const emp = allEmployees.find(e => e.id === loanFormData.employee_id);
                              return emp ? `${emp.employee_code} - ${emp.first_name} ${emp.last_name}` : "Seleccionar empleado";
                            })()
                            : "Seleccionar empleado"}
                          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-full p-0" align="start">
                        <Command>
                          <CommandInput placeholder="Buscar empleado..." />
                          <CommandList>
                            <CommandEmpty>No se encontraron empleados.</CommandEmpty>
                            <CommandGroup>
                              {allEmployees.map((emp) => (
                                <CommandItem
                                  key={emp.id}
                                  value={`${emp.employee_code} ${emp.first_name} ${emp.last_name}`}
                                  onSelect={() => {
                                    setFormError("");
                                    setLoanFormData({ ...loanFormData, employee_id: emp.id });
                                    setOpenEmployeeCombobox(false);
                                  }}
                                >
                                  <Check
                                    className={cn(
                                      "mr-2 h-4 w-4",
                                      loanFormData.employee_id === emp.id ? "opacity-100" : "opacity-0"
                                    )}
                                  />
                                  {emp.employee_code} - {emp.first_name} {emp.last_name}
                                </CommandItem>
                              ))}
                            </CommandGroup>
                          </CommandList>
                        </Command>
                      </PopoverContent>
                    </Popover>
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-slate-900 mb-2">
                      Tipo de Préstamo *
                    </label>
                    <Select 
                      value={loanFormData.loan_type_id}
                      onValueChange={(value) => {
                        setFormError("");
                        // Los conceptos se heredan del tipo; se pueden ajustar por préstamo.
                        const type = loanTypes.find(t => t.id === value) || {};
                        setLoanFormData({
                          ...loanFormData,
                          loan_type_id: value,
                          disbursement_concept_id: type.disbursement_concept_id || loanFormData.disbursement_concept_id,
                          installment_concept_id: type.installment_concept_id || loanFormData.installment_concept_id,
                          purchase_concept_id: type.purchase_concept_id || loanFormData.purchase_concept_id,
                        });
                      }}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Seleccionar tipo" />
                      </SelectTrigger>
                      <SelectContent>
                        {loanTypes.filter(t => t.is_active).map(type => (
                          <SelectItem key={type.id} value={type.id}>
                            {type.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-4 space-y-3">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">Conceptos asociados (catálogo de planilla)</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Se heredan del tipo de préstamo y definen el código y la descripción que aparecerán
                        en la boleta. Se guarda el identificador del concepto, no el código.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <LoanConceptSelect
                        label="Entrega del capital"
                        conceptType="Ingreso"
                        catalog={conceptCatalog}
                        value={loanFormData.disbursement_concept_id}
                        onChange={(v) => setLoanFormData({ ...loanFormData, disbursement_concept_id: v })}
                      />
                      <LoanConceptSelect
                        label="Cuota de préstamo"
                        conceptType="Descuento"
                        catalog={conceptCatalog}
                        value={loanFormData.installment_concept_id}
                        onChange={(v) => setLoanFormData({ ...loanFormData, installment_concept_id: v })}
                      />
                      <LoanConceptSelect
                        label="Descuento por compra"
                        conceptType="Descuento"
                        catalog={conceptCatalog}
                        value={loanFormData.purchase_concept_id}
                        onChange={(v) => setLoanFormData({ ...loanFormData, purchase_concept_id: v })}
                      />
                    </div>
                    {missingLoanConcepts.length > 0 && (
                      <div className="text-xs text-amber-700 space-y-0.5">
                        {missingLoanConcepts.map((message, idx) => (
                          <p key={idx} className="flex items-start gap-1.5">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            {message}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-semibold text-slate-900 mb-2">
                        Monto total de la deuda *
                      </label>
                      <Input
                        type="number"
                        step="0.01"
                        placeholder="0.00"
                        value={loanFormData.amount}
                        disabled={disbursementLocked}
                        onChange={(e) => handleAmountChange(e.target.value)}
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-semibold text-slate-900 mb-2">
                        Número de Cuotas *
                      </label>
                      <Input
                        type="number"
                        min="1"
                        max={MAX_LOAN_INSTALLMENTS}
                        placeholder="12"
                        value={loanFormData.total_installments}
                        onChange={(e) => handleInstallmentsCountChange(e.target.value)}
                      />
                      <p className="text-xs text-slate-500 mt-1">Máximo {MAX_LOAN_INSTALLMENTS} cuotas (12 meses)</p>
                    </div>
                  </div>

                  <LoanInstallmentsEditor
                    amounts={installmentAmounts}
                    startDate={loanFormData.start_date}
                    totalAmount={totalLoanAmount}
                    onChange={handleInstallmentAmountChange}
                  />

                  <div>
                    <label className="block text-sm font-semibold text-slate-900 mb-2">
                      Inicio de Descuentos *
                    </label>
                    <Input
                      type="date"
                      value={loanFormData.start_date}
                      onChange={(e) => { setFormError(""); setLoanFormData({ ...loanFormData, start_date: e.target.value }); }}
                    />
                    <p className="text-xs text-slate-500 mt-1">
                      Cuándo empiezan a descontarse las cuotas. Es independiente de la fecha de desembolso.
                    </p>
                  </div>

                  <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-4 space-y-4">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">Origen de la deuda y entrega del dinero</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        El origen define si existió entrega de dinero. No se deduce de la creación, la aprobación ni del inicio de descuentos.
                      </p>
                    </div>

                    <div>
                      <label className="block text-sm font-semibold text-slate-900 mb-2">
                        Origen de la deuda {!editingLoan && "*"}
                      </label>
                      <Select
                        value={loanFormData.debt_origin}
                        onValueChange={(value) => { setFormError(""); setLoanFormData({ ...loanFormData, debt_origin: value }); }}
                      >
                        <SelectTrigger><SelectValue placeholder="Seleccionar origen" /></SelectTrigger>
                        <SelectContent>
                          {DEBT_ORIGINS.map(origin => (
                            <SelectItem key={origin} value={origin}>{origin}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {isLegacyLoan && !loanFormData.debt_origin && (
                        <p className="text-xs text-slate-500 mt-1">
                          Registro histórico sin clasificar: modalidad «{editingLoan.disbursement_method}». Conserva su tratamiento; puedes completar medio, entidad y referencia.
                        </p>
                      )}
                    </div>

                    {isPurchaseOrigin ? (
                      <>
                        <div>
                          <label className="block text-sm font-semibold text-slate-900 mb-2">
                            Concepto de la compra o deuda *
                          </label>
                          <Input
                            value={loanFormData.debt_concept}
                            onChange={(e) => { setFormError(""); setLoanFormData({ ...loanFormData, debt_concept: e.target.value }); }}
                            placeholder="Ej: compra de puerta"
                          />
                        </div>
                        <div>
                          <label className="block text-sm font-semibold text-slate-900 mb-2">
                            Documento de sustento *
                          </label>
                          <Input
                            value={loanFormData.supporting_document}
                            onChange={(e) => { setFormError(""); setLoanFormData({ ...loanFormData, supporting_document: e.target.value }); }}
                            placeholder="Factura, boleta o documento interno"
                          />
                        </div>
                        <p className="text-xs text-slate-600 flex items-start gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          No aplica: operación sin entrega de dinero. Solo se descuenta la cuota en la boleta; no se registra banco, medio ni confirmación de entrega.
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <label className="block text-sm font-semibold text-slate-900 mb-2">
                              Medio de desembolso {!editingLoan && "*"}
                            </label>
                            <Select
                              value={loanFormData.disbursement_medium}
                              onValueChange={(value) => { setFormError(""); setLoanFormData({ ...loanFormData, disbursement_medium: value }); }}
                            >
                              <SelectTrigger><SelectValue placeholder="Seleccionar medio" /></SelectTrigger>
                              <SelectContent>
                                {DISBURSEMENT_MEDIUMS.map(medium => (
                                  <SelectItem key={medium} value={medium}>{medium}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div>
                            <label className="block text-sm font-semibold text-slate-900 mb-2">
                              Entidad bancaria {!editingLoan && loanFormData.disbursement_medium !== CASH_MEDIUM && "*"}
                            </label>
                            <Input
                              list="loan-bank-entities"
                              value={loanFormData.disbursement_entity}
                              disabled={loanFormData.disbursement_medium === CASH_MEDIUM}
                              onChange={(e) => { setFormError(""); setLoanFormData({ ...loanFormData, disbursement_entity: e.target.value }); }}
                              placeholder={loanFormData.disbursement_medium === CASH_MEDIUM ? "No aplica" : "BBVA, BCP, Caja Arequipa..."}
                            />
                            <datalist id="loan-bank-entities">
                              {BANK_ENTITIES.map(entity => (
                                <option key={entity} value={entity} />
                              ))}
                            </datalist>
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <label className="block text-sm font-semibold text-slate-900 mb-2">
                              Fecha efectiva del desembolso {!editingLoan && "*"}
                            </label>
                            <Input
                              type="date"
                              value={loanFormData.disbursement_date}
                              disabled={disbursementLocked}
                              onChange={(e) => { setFormError(""); setLoanFormData({ ...loanFormData, disbursement_date: e.target.value }); }}
                            />
                          </div>
                          <div>
                            <label className="block text-sm font-semibold text-slate-900 mb-2">
                              Referencia / sustento {!editingLoan && loanFormData.disbursement_medium !== CASH_MEDIUM && "*"}
                            </label>
                            <Input
                              value={loanFormData.disbursement_reference}
                              onChange={(e) => { setFormError(""); setLoanFormData({ ...loanFormData, disbursement_reference: e.target.value }); }}
                              placeholder="N° de operación, cheque o comprobante"
                            />
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="flex items-center gap-2 text-sm text-slate-700">
                            <Checkbox
                              checked={loanFormData.disbursement_confirmed}
                              onCheckedChange={(checked) => setLoanFormData({
                                ...loanFormData,
                                disbursement_confirmed: Boolean(checked),
                                disbursement_confirmed_date: checked
                                  ? (loanFormData.disbursement_confirmed_date || format(new Date(), "yyyy-MM-dd"))
                                  : "",
                              })}
                            />
                            Entrega confirmada al trabajador
                          </label>
                          {loanFormData.disbursement_confirmed && (
                            <Input
                              type="date"
                              className="w-44"
                              value={loanFormData.disbursement_confirmed_date}
                              onChange={(e) => setLoanFormData({ ...loanFormData, disbursement_confirmed_date: e.target.value })}
                            />
                          )}
                        </div>
                        {isLegacyLoan && (
                          <p className="text-xs text-slate-600">
                            Modalidad histórica «{editingLoan.disbursement_method}»: se conserva sin cambios. Registra el medio y la entidad para completar el sustento.
                          </p>
                        )}
                        <p className="text-xs text-slate-600">
                          La boleta del período de la fecha efectiva informa la entrega con su medio, entidad y referencia. El descuento de las cuotas es independiente y no vuelve a entregar el dinero.
                        </p>
                        {disbursementLocked && (
                          <p className="text-xs text-amber-700 flex items-start gap-1.5">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            El desembolso ya está incluido en una boleta {editingLinkedPayslip?.status?.toLowerCase()}: el monto y la fecha no se pueden modificar. El medio, la entidad y la referencia sí se pueden completar.
                          </p>
                        )}
                      </>
                    )}
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-slate-900 mb-2">
                      Notas
                    </label>
                    <Textarea
                      value={loanFormData.notes}
                      onChange={(e) => setLoanFormData({ ...loanFormData, notes: e.target.value })}
                      placeholder="Información adicional del préstamo..."
                      rows={3}
                    />
                  </div>

                  <div className="flex gap-3">
                    <Button
                      variant="outline"
                      className="flex-1"
                      onClick={resetForm}
                    >
                      Cancelar
                    </Button>
                    <Button
                      className="flex-1 bg-indigo-600 hover:bg-indigo-700"
                      onClick={handleSubmit}
                      disabled={createLoanMutation.isPending || updateLoanMutation.isPending}
                    >
                      {createLoanMutation.isPending || updateLoanMutation.isPending 
                        ? "Procesando..." 
                        : editingLoan ? "Actualizar" : "Registrar Préstamo"}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </PermissionGuard>
  );
}
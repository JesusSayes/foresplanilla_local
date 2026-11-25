import React, { useEffect, useState } from "react";
import { useAuth } from '@/lib/AuthContext';
import { entitiesAPI } from '@/api/entitiesClient';
import { getPublicAssetUrl } from "@/api/apiConfig";
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import {
  FileText, Plus, Edit, Download, Search, Calendar,
  CheckCircle, AlertCircle, XCircle, Star, PenLine, Shield, Users, ScrollText
} from "lucide-react";
import { format } from "date-fns";
import { todayLima, parseDateLima } from "@/lib/dateUtils";
import { resolveContractStatusForSave, dateRangesOverlap, isCancelledContractStatus } from "@/lib/contractLifecycle";
import ContractStatusCorrectionModal from "../components/contracts/ContractStatusCorrectionModal";
import { toast } from "sonner";
import { generateContractPDF } from "../components/contracts/ContractTemplate";
import SignedContractViewer from "../components/contracts/SignedContractViewer";
import { usePermissions } from "../components/hooks/usePermissions";
import { MapPin } from "lucide-react";

export default function ContractManagement() {
  const { user: currentUser } = useAuth();
  // const employee = currentUser?.employee || null;
  const [showForm, setShowForm] = useState(false);
  const [editingContract, setEditingContract] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [signatureFilter, setSignatureFilter] = useState("all"); // all | signed | pending
  const [expiryFilter, setExpiryFilter] = useState("all"); // all | 15days | 30days
  const [formData, setFormData] = useState({});
  const [areaSearchTerm, setAreaSearchTerm] = useState("");
  const [unidadSearchTerm, setUnidadSearchTerm] = useState("");
  const [cargoSearchTerm, setCargoSearchTerm] = useState("");
  const [siteSearchTerm, setSiteSearchTerm] = useState("");
  const [employeeSearchTerm, setEmployeeSearchTerm] = useState("");
  const [conflictingContract, setConflictingContract] = useState(null);
  const [selectedForBulkSign, setSelectedForBulkSign] = useState(new Set());
  const [confirmSign, setConfirmSign] = useState(null); // { mode: 'single'|'bulk', contract?: contract }
  const [isBulkSigning, setIsBulkSigning] = useState(false);
  const [signatureImageUrl, setSignatureImageUrl] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [siteFilterContracts, setSiteFilterContracts] = useState("all");
  const [staffStatusFilter, setStaffStatusFilter] = useState("Activo"); // Activo | Cesado | all
  const [viewingContract, setViewingContract] = useState(null);
  const [showStatusReview, setShowStatusReview] = useState(false);
  const PAGE_SIZE = 50;

  const queryClient = useQueryClient();
  const { hasPermission, employee, getAccessibleSites, loading: loadingPerms } = usePermissions();

  const { data: allEmployees = [] } = useQuery({
    queryKey: ["allEmployees", "contracts"],
    // Incluir activos y cesados para consultar el historial de contratos.
    queryFn: () => entitiesAPI.Employee.list("-created_date"),
  });

  const { data: areaUnidadCargos = [] } = useQuery({
    queryKey: ["areaUnidadCargos"],
    queryFn: async () => {
      const all = await entitiesAPI.AreaUnidadCargo.list("area");
      return all.filter(a => a.is_active !== false);
    },
  });

  const { data: sites = [] } = useQuery({
    queryKey: ["sites"],
    queryFn: async () => {
      const allSites = await entitiesAPI.Site.list("name");
      return allSites.filter(s => s.is_active);
    },
  });

  const { data: contracts = [], isLoading } = useQuery({
    queryKey: ["contracts"],
    queryFn: async () => {
      return await entitiesAPI.Contract.list("-created_date");
    },
  });

  const { data: contractTemplates = [] } = useQuery({
    queryKey: ["contractTemplates"],
    queryFn: async () => {
      const templates = await entitiesAPI.ContractTemplate.list("-created_date");
      return templates.filter(t => t.is_active);
    },
    enabled: !!employee,
  });

  const { data: companyInfo } = useQuery({
    queryKey: ["companyInfo"],
    queryFn: async () => {
      const info = await entitiesAPI.CompanyInfo.list("-created_date");
      return info.length > 0 ? info[0] : null;
    },
    enabled: !!employee,
  });

  const defaultTemplate = contractTemplates.find(t => t.is_default) || contractTemplates[0] || null;

  const createContractMutation = useMutation({
    mutationFn: async (data) => {
      if (!data.contract_number) {
        const year = parseInt(todayLima().substring(0, 4));
        const existing = await entitiesAPI.Contract.list("-created_date");
        const thisYear = existing.filter(c => c.contract_number?.startsWith(`CTR-${year}`));
        data.contract_number = `CTR-${year}-${String(thisYear.length + 1).padStart(3, '0')}`;
      }

      return await entitiesAPI.Contract.create(data);
    },
    onSuccess: (newContract) => {
      queryClient.invalidateQueries({ queryKey: ["contracts"] });
      queryClient.invalidateQueries({ queryKey: ["allEmployees"] });
      toast.success(`Contrato ${newContract.contract_number} creado correctamente`);
      resetForm();
    },
    onError: () => toast.error("Error al crear el contrato"),
  });

  const updateContractMutation = useMutation({
    mutationFn: async ({ id, data }) => {
      return await entitiesAPI.Contract.update(id, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["contracts"] });
      queryClient.invalidateQueries({ queryKey: ["allEmployees"] });
      toast.success("Contrato actualizado correctamente");
      resetForm();
    },
    onError: () => toast.error("Error al actualizar el contrato"),
  });

  const updateStatusMutation = useMutation({
    mutationFn: async ({ id, status }) => {
      return await entitiesAPI.Contract.update(id, { status });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["contracts"] });
      queryClient.invalidateQueries({ queryKey: ["allEmployees"] });
      toast.success("Estado actualizado");
    },
  });

  const signContractMutation = useMutation({
    mutationFn: ({ id }) => entitiesAPI.Contract.update(id, {
      is_digitally_signed: true,
      digital_signature_date: new Date(new Date().toLocaleString("en-US", { timeZone: "America/Lima" })).toISOString(),
      digital_signature_by: currentUser?.email || "",
      digital_signature_name: companyInfo?.legal_representative || (employee ? `${employee.first_name} ${employee.last_name}` : ""),
      digital_signature_image_url: companyInfo?.legal_representative_signature_url || signatureImageUrl || "",
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["contracts"] }),
  });

  const initializeForm = (contract = null, emp = null) => {
    const normalizeDate = (d) => {
      if (!d) return "";
      // Si ya es string "yyyy-MM-dd", devolver tal cual (se guardó en Lima)
      if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
      // Si es Date object o ISO string, convertir a Lima
      const dt = parseDateLima(typeof d === "string" ? d.substring(0, 10) : new Date(d).toLocaleDateString("en-CA", { timeZone: "America/Lima" }));
      return dt ? dt.toLocaleDateString("en-CA", { timeZone: "America/Lima" }) : "";
    };
    const contractType = contract?.contract_type || "Indeterminado";
    let selectedTemplateId = contract?.template_id || "";

    // Si no tiene plantilla asignada, buscar la más adecuada
    if (!selectedTemplateId && contractTemplates.length > 0) {
      // Buscar plantilla específica para el tipo de contrato
      const typeSpecificTemplate = contractTemplates.find(t =>
        t.contract_types?.includes(contractType)
      );
      // Si no hay específica, usar la default
      selectedTemplateId = typeSpecificTemplate?.id || defaultTemplate?.id || "";
    }
    setFormData({
      employee_id: contract?.employee_id || emp?.id || "",
      contract_number: contract?.contract_number || "",
      contract_type: contractType,
      template_id: selectedTemplateId,
      start_date: normalizeDate(contract?.start_date),
      end_date: normalizeDate(contract?.end_date),
      position: contract?.position || emp?.position || "",
      area_trabajo: contract?.area_trabajo || emp?.area_trabajo || "",
      unidad_trabajo: contract?.unidad_trabajo || emp?.unidad_trabajo || "",
      department: contract?.department || emp?.department_name || "",
      work_location: contract?.work_location || emp?.site || "",
      salary: contract?.salary || emp?.base_salary || "",
      activity_cost: contract ? (contract.activity_cost ?? "") : (emp?.activity_cost ?? ""),
      food_cost: contract ? (contract.food_cost ?? "") : (emp?.food_cost ?? ""),
      transport_cost: contract ? (contract.transport_cost ?? "") : (emp?.transport_cost ?? ""),
      work_schedule: contract?.work_schedule || "Lunes a Viernes de 9:00 AM a 6:00 PM",
      weekly_hours: contract?.weekly_hours || 48,
      functions: contract?.functions || "",
      benefits: contract?.benefits || "",
      trial_period_days: contract?.trial_period_days || 90,
      renewable: contract?.renewable || false,
      status: contract?.status || "Vigente",
      signed_date: normalizeDate(contract?.signed_date) || todayLima(),
      notes: contract?.notes || "",
    });
  };

  // AreaUnidadCargo cascada
  const areas = [...new Set(areaUnidadCargos.map(a => a.area))].sort();
  const unidadesForArea = formData.area_trabajo
    ? [...new Set(areaUnidadCargos.filter(a => a.area === formData.area_trabajo).map(a => a.unidad))].sort()
    : [];
  const cargosForUnidad = formData.area_trabajo && formData.unidad_trabajo
    ? [...new Set(areaUnidadCargos.filter(a => a.area === formData.area_trabajo && a.unidad === formData.unidad_trabajo).map(a => a.cargo))].sort()
    : [];

  const handleCreate = () => {
    setEmployeeSearchTerm(""); setAreaSearchTerm(""); setUnidadSearchTerm(""); setCargoSearchTerm(""); setSiteSearchTerm("");
    initializeForm();
    setEditingContract(null);
    setShowForm(true);
  };

  const handleEdit = (contract) => {
    setEmployeeSearchTerm(""); setAreaSearchTerm(""); setUnidadSearchTerm(""); setCargoSearchTerm(""); setSiteSearchTerm("");
    initializeForm(contract);
    setEditingContract(contract);
    setShowForm(true);
  };

  // Datos a guardar: un contrato cuyo inicio es futuro se registra como Pendiente.
  const buildContractPayload = () => ({
    ...formData,
    salary: parseFloat(formData.salary) || 0,
    activity_cost: parseFloat(formData.activity_cost) || 0,
    food_cost: parseFloat(formData.food_cost) || 0,
    transport_cost: parseFloat(formData.transport_cost) || 0,
    start_date: formData.start_date || null,
    end_date: formData.contract_type === "Indeterminado" ? null : formData.end_date || null,
    signed_date: formData.signed_date || null,
    status: resolveContractStatusForSave(formData.status, formData.start_date, todayLima()),
  });

  const handleSubmit = () => {
    if (!formData.employee_id || !formData.contract_type || !formData.start_date || !formData.position || !formData.salary) {
      toast.error("Completa los campos obligatorios");
      return;
    }
    if (contractTemplates.length > 0 && !formData.template_id) {
      toast.error("Selecciona una plantilla de contrato");
      return;
    }
    if (formData.contract_type !== "Indeterminado" && !formData.end_date) {
      toast.error("La fecha de fin es obligatoria para contratos a plazo fijo");
      return;
    }
    const dataToSave = buildContractPayload();
    if (editingContract) {
      updateContractMutation.mutate({ id: editingContract.id, data: dataToSave });
      return;
    }
    // Solo es conflicto si los períodos se superponen de verdad: una renovación futura
    // no obliga a finalizar el contrato que todavía está vigente.
    const overlapping = contracts.find(c =>
      c.employee_id === formData.employee_id &&
      !isCancelledContractStatus(c.status) &&
      (c.status === "Vigente" || c.status === "Pendiente") &&
      dateRangesOverlap(dataToSave.start_date, dataToSave.end_date, c.start_date, c.end_date)
    );
    const startsLifecycle = dataToSave.status === "Vigente" || dataToSave.status === "Pendiente";
    if (overlapping && startsLifecycle) {
      setConflictingContract(overlapping);
      return;
    }
    createContractMutation.mutate(dataToSave);
  };

  const handleResolveConflict = (newStatus) => {
    updateStatusMutation.mutate({ id: conflictingContract.id, status: newStatus }, {
      onSuccess: () => {
        setConflictingContract(null);
        createContractMutation.mutate(buildContractPayload());
      }
    });
  };

  const handleGeneratePDF = async (contract) => {
    const emp = allEmployees.find(e => e.id === contract.employee_id);
    if (!emp) { toast.error("Empleado no encontrado"); return; }
    try {
      // Recargar plantillas y datos de empresa antes de generar PDF
      const templates = await entitiesAPI.ContractTemplate.list("-created_date");

      // Buscar la plantilla específica del contrato o usar la default
      let template = contract.template_id ? templates.find(t => t.id === contract.template_id) : null;
      // Buscar plantilla específica para el tipo de contrato
      if (!template) template = templates.find(t => t.contract_types?.includes(contract.contract_type) && t.is_active);
      // Usar la plantilla por defecto
      if (!template) template = templates.find(t => t.is_default && t.is_active);
      if (!template && templates.length > 0) template = templates[0];

      const companyData = companyInfo || {};

      await generateContractPDF(emp, contract, companyData, template);
      toast.success("PDF generado exitosamente");
    } catch (error) {
      toast.error("Error al generar el PDF: " + error.message);
    }
  };

  const handleSignSingle = (contract) => {
    setSignatureImageUrl(companyInfo?.legal_representative_signature_url || "");
    setConfirmSign({ mode: 'single', contract });
  };

  const handleConfirmSign = async () => {
    if (!confirmSign) return;
    if (confirmSign.mode === 'single') {
      await signContractMutation.mutateAsync({ id: confirmSign.contract.id });
      toast.success(`Contrato ${confirmSign.contract.contract_number} firmado digitalmente`);
    } else {
      setIsBulkSigning(true);
      let signed = 0;
      for (const id of selectedForBulkSign) {
        await signContractMutation.mutateAsync({ id });
        signed++;
      }
      setIsBulkSigning(false);
      setSelectedForBulkSign(new Set());
      toast.success(`${signed} contrato(s) firmado(s) digitalmente`);
    }
    setConfirmSign(null);
    setSignatureImageUrl("");
  };

  const toggleBulkSelect = (contractId) => {
    setSelectedForBulkSign(prev => {
      const next = new Set(prev);
      next.has(contractId) ? next.delete(contractId) : next.add(contractId);
      return next;
    });
  };

  const resetForm = () => {
    setFormData({}); setEditingContract(null); setShowForm(false); setConflictingContract(null);
    setEmployeeSearchTerm(""); setAreaSearchTerm(""); setUnidadSearchTerm(""); setCargoSearchTerm(""); setSiteSearchTerm("");
  };

  // Se puede firmar antes del inicio: firmar no activa el contrato.
  const isSignable = (c) => !c.is_digitally_signed && (c.status === "Vigente" || c.status === "Pendiente");
  const pendingSignContracts = contracts.filter(isSignable);

  // Restricción de sedes (null=todas, undefined=cargando, [...]=lista)
  const accessibleSites = loadingPerms ? undefined : getAccessibleSites();
  const isSiteRestricted = accessibleSites !== null && accessibleSites !== undefined;
  const hasSingleSite = isSiteRestricted && Array.isArray(accessibleSites) && accessibleSites.length === 1;

  // Auto-aplicar filtro de sede cuando hay restricción a una sola sede
  useEffect(() => {
    if (hasSingleSite) {
      setSiteFilterContracts(accessibleSites[0]);
    }
  }, [hasSingleSite, Array.isArray(accessibleSites) ? accessibleSites.join(",") : ""]);

  // Reset page when filters change
  const handleFilterChange = (setter) => (val) => { setter(val); setCurrentPage(1); };

  const filteredContracts = contracts.filter(c => {
    const emp = allEmployees.find(e => e.id === c.employee_id);
    if (!emp) return false;
    // Filtrar por sede accesible (mientras carga, no mostrar nada)
    if (accessibleSites === undefined) return false;
    if (isSiteRestricted && !accessibleSites.includes(emp.site)) return false;
    const matchesSearch = !searchTerm || (
      emp.first_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      emp.last_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      emp.employee_code.toLowerCase().includes(searchTerm.toLowerCase()) ||
      c.contract_number?.toLowerCase().includes(searchTerm.toLowerCase())
    );
    const matchesStatus = statusFilter === "all" || c.status === statusFilter;
    const isSigned = !!c.is_digitally_signed;
    const matchesSign = signatureFilter === "all" || (signatureFilter === "signed" ? isSigned : !isSigned);
    // Filtro de sede (selector UI)
    const matchesSite = siteFilterContracts === "all" || emp.site === siteFilterContracts;
    // Filtro de personal: activo / cesado
    const matchesStaff = staffStatusFilter === "all" || (emp.status || "Activo") === staffStatusFilter;

    // Filtro de vencimiento
    let matchesExpiry = true;
    if (expiryFilter !== "all") {
      if (c.contract_type === "Indeterminado" && !c.end_date) {
        matchesExpiry = false;
      } else if (c.end_date) {
        const today = parseDateLima(todayLima());
        const endDate = parseDateLima(c.end_date.split('T')[0]);
        const daysUntilExpiry = Math.ceil((endDate - today) / (1000 * 60 * 60 * 24));
        if (expiryFilter === "15days") {
          matchesExpiry = daysUntilExpiry > 0 && daysUntilExpiry <= 15;
        } else if (expiryFilter === "30days") {
          matchesExpiry = daysUntilExpiry > 0 && daysUntilExpiry <= 30;
        }
      } else {
        matchesExpiry = false;
      }
    }

    return matchesSearch && matchesStatus && matchesSign && matchesSite && matchesExpiry && matchesStaff && (expiryFilter === "all" || c.status === "Vigente");
  });

  const totalPages = Math.ceil(filteredContracts.length / PAGE_SIZE);
  const paginatedContracts = filteredContracts.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  // Cálculo de estadísticas — sobre el universo filtrado por sede accesible
  // (sin filtros transitorios), usando los mismos criterios que los badges de la tabla:
  // firmados = is_digitally_signed; pendienteFirma = !is_digitally_signed (sin importar status).
  const todayForExpiry = parseDateLima(todayLima());
  const scopedContracts = contracts.filter(c => {
    const emp = allEmployees.find(e => e.id === c.employee_id);
    if (!emp) return false;
    if (accessibleSites === undefined) return false;
    if (isSiteRestricted && !accessibleSites.includes(emp.site)) return false;
    if (staffStatusFilter !== "all" && (emp.status || "Activo") !== staffStatusFilter) return false;
    return true;
  });
  const stats = {
    vigentes: scopedContracts.filter(c => c.status === "Vigente").length,
    pendientes: scopedContracts.filter(c => c.status === "Pendiente").length,
    vencidos: scopedContracts.filter(c => c.status === "Vencido").length,
    porVencer30: scopedContracts.filter(c => {
      if (c.status !== "Vigente" || !c.end_date) return false;
      const endDate = parseDateLima(c.end_date.split("T")[0]);
      const days = Math.ceil((endDate - todayForExpiry) / (1000 * 60 * 60 * 24));
      return days > 0 && days <= 30;
    }).length,
    firmados: scopedContracts.filter(c => c.is_digitally_signed).length,
    pendienteFirma: scopedContracts.filter(c => !c.is_digitally_signed).length,
  };

  const getStatusConfig = (status) => ({
    "Pendiente": { color: "bg-amber-100 text-amber-700 border-amber-200", icon: Calendar },
    "Vigente": { color: "bg-green-100 text-green-700 border-green-200", icon: CheckCircle },
    "Vencido": { color: "bg-red-100 text-red-700 border-red-200", icon: XCircle },
    "Rescindido": { color: "bg-gray-100 text-gray-700 border-gray-200", icon: XCircle },
    "Renovado": { color: "bg-blue-100 text-blue-700 border-blue-200", icon: CheckCircle },
  }[status] || { color: "bg-green-100 text-green-700 border-green-200", icon: CheckCircle });

  if (loadingPerms) {
    return <div className="min-h-screen flex items-center justify-center"><div className="w-10 h-10 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" /></div>;
  }

  if (!employee || (!hasPermission("contracts.view") && !hasPermission("system.admin"))) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <Card className="max-w-md"><CardContent className="p-8 text-center">
          <h3 className="text-xl font-bold text-slate-900 mb-2">Acceso Denegado</h3>
          <p className="text-slate-600">No tienes permisos para gestionar contratos</p>
        </CardContent></Card>
      </div>
    );
  }

  const canManage = hasPermission("contracts.create") || hasPermission("system.admin");

  // El botón "Firmar" solo se habilita para el representante legal:
  // el DNI del empleado logueado debe coincidir con el DNI del representante legal en CompanyInfo
  const canSign = !!(
    employee &&
    companyInfo?.legal_representative_dni &&
    employee.document_number &&
    employee.document_number.trim() === companyInfo.legal_representative_dni.trim()
  );

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
        {/* Header */}
        <div className="mb-6">
          <h1 className="text-2xl sm:text-4xl font-bold text-slate-900 mb-1">Gestión de Contratos</h1>
          <p className="text-slate-600">Registra, administra y firma digitalmente los contratos laborales</p>
        </div>

        {/* Stats — tarjetas interactivas que aplican el filtro correspondiente */}
        <div className="flex flex-wrap gap-3 mb-6">
          {[
            { label: "Vigentes", value: stats.vigentes, icon: CheckCircle,
              activeCls: "bg-green-50 border-green-400 ring-1 ring-green-300", iconCls: "text-green-600",
              active: statusFilter === "Vigente",
              onClick: () => handleFilterChange(setStatusFilter)(statusFilter === "Vigente" ? "all" : "Vigente") },
            { label: "Pendientes", value: stats.pendientes, icon: Calendar,
              activeCls: "bg-amber-50 border-amber-400 ring-1 ring-amber-300", iconCls: "text-amber-600",
              active: statusFilter === "Pendiente",
              onClick: () => handleFilterChange(setStatusFilter)(statusFilter === "Pendiente" ? "all" : "Pendiente") },
            { label: "Vencidos", value: stats.vencidos, icon: XCircle,
              activeCls: "bg-red-50 border-red-400 ring-1 ring-red-300", iconCls: "text-red-600",
              active: statusFilter === "Vencido",
              onClick: () => handleFilterChange(setStatusFilter)(statusFilter === "Vencido" ? "all" : "Vencido") },
            { label: "Por Vencer (30d)", value: stats.porVencer30, icon: Calendar,
              activeCls: "bg-amber-50 border-amber-400 ring-1 ring-amber-300", iconCls: "text-amber-600",
              active: expiryFilter === "30days",
              onClick: () => handleFilterChange(setExpiryFilter)(expiryFilter === "30days" ? "all" : "30days") },
            { label: "Firmados", value: stats.firmados, icon: PenLine,
              activeCls: "bg-blue-50 border-blue-400 ring-1 ring-blue-300", iconCls: "text-blue-600",
              active: signatureFilter === "signed",
              onClick: () => handleFilterChange(setSignatureFilter)(signatureFilter === "signed" ? "all" : "signed") },
            { label: "Pendiente Firma", value: stats.pendienteFirma, icon: AlertCircle,
              activeCls: "bg-orange-50 border-orange-400 ring-1 ring-orange-300", iconCls: "text-orange-600",
              active: signatureFilter === "pending",
              onClick: () => handleFilterChange(setSignatureFilter)(signatureFilter === "pending" ? "all" : "pending") },
          ].map(({ label, value, icon: StatIcon, activeCls, iconCls, active, onClick }) => (
            <button
              key={label}
              onClick={onClick}
              className={`flex items-center gap-3 px-4 py-2.5 rounded-lg border shadow-sm transition-all ${
                active
                  ? activeCls
                  : "bg-white border-slate-200 hover:border-slate-300 hover:shadow-md"
              }`}
            >
              <StatIcon className={`w-5 h-5 ${iconCls}`} />
              <div className="flex items-baseline gap-2">
                <span className="text-xl font-bold text-slate-900">{value}</span>
                <span className="text-sm text-slate-600">{label}</span>
              </div>
            </button>
          ))}
        </div>

        {/* Firma masiva - solo si tiene permiso y hay pendientes seleccionados */}
        {canSign && selectedForBulkSign.size > 0 && (
          <div className="mb-4 p-3 bg-indigo-50 border border-indigo-200 rounded-lg flex items-center justify-between">
            <div className="flex items-center gap-2">
              <PenLine className="w-4 h-4 text-indigo-600" />
              <span className="text-sm font-medium text-indigo-800">{selectedForBulkSign.size} contrato(s) seleccionado(s) para firma masiva</span>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setSelectedForBulkSign(new Set())}>Deseleccionar</Button>
              <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700" onClick={() => {
                setSignatureImageUrl(companyInfo?.legal_representative_signature_url || "");
                setConfirmSign({ mode: 'bulk' });
              }}>
                <PenLine className="w-4 h-4 mr-1" /> Firmar {selectedForBulkSign.size} seleccionados
              </Button>
            </div>
          </div>
        )}

        {/* Main Card */}
        <Card className="border-0 shadow-lg">
          <CardHeader className="border-b bg-slate-50/50">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CardTitle className="text-xl font-bold">Contratos Registrados</CardTitle>
              {canManage && (
                <div className="flex flex-wrap gap-2">
                  {hasPermission("system.admin") && (
                    <Button variant="outline" onClick={() => setShowStatusReview(true)}>
                      <Shield className="w-4 h-4 mr-2" /> Revisar estados
                    </Button>
                  )}
                  <Button onClick={handleCreate} className="bg-indigo-600 hover:bg-indigo-700">
                    <Plus className="w-4 h-4 mr-2" /> Nuevo Contrato
                  </Button>
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent className="p-6">
            {/* Filters */}
            <div className="flex flex-wrap items-center gap-3 mb-6">
              <div className="flex-1 min-w-56 relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 w-4 h-4" />
                <Input placeholder="Buscar por empleado o N° contrato..." value={searchTerm} onChange={(e) => { setSearchTerm(e.target.value); setCurrentPage(1); }} className="pl-9" />
              </div>
              <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setCurrentPage(1); }}>
                <SelectTrigger className="w-36"><SelectValue placeholder="Estado" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos los estados</SelectItem>
                  <SelectItem value="Pendiente">Pendiente</SelectItem>
                  <SelectItem value="Vigente">Vigente</SelectItem>
                  <SelectItem value="Vencido">Vencido</SelectItem>
                  <SelectItem value="Rescindido">Rescindido</SelectItem>
                  <SelectItem value="Renovado">Renovado</SelectItem>
                </SelectContent>
              </Select>
              <Select value={staffStatusFilter} onValueChange={(v) => { setStaffStatusFilter(v); setCurrentPage(1); }}>
                <SelectTrigger className="w-36"><SelectValue placeholder="Personal" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Activo">Personal Activo</SelectItem>
                  <SelectItem value="Cesado">Personal Cesado</SelectItem>
                  <SelectItem value="all">Activos y cesados</SelectItem>
                </SelectContent>
              </Select>
              <Select value={signatureFilter} onValueChange={(v) => { setSignatureFilter(v); setCurrentPage(1); }}>
                <SelectTrigger className="w-44"><SelectValue placeholder="Firma digital" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas las firmas</SelectItem>
                  <SelectItem value="signed"><div className="flex items-center gap-2"><PenLine className="w-4 h-4 text-blue-600" />Firmados digitalmente</div></SelectItem>
                  <SelectItem value="pending"><div className="flex items-center gap-2"><AlertCircle className="w-4 h-4 text-amber-600" />Pendiente de firma</div></SelectItem>
                </SelectContent>
              </Select>
              <Select value={expiryFilter} onValueChange={(v) => { setExpiryFilter(v); setCurrentPage(1); }}>
                <SelectTrigger className="w-44"><SelectValue placeholder="Por vencer" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos los contratos</SelectItem>
                  <SelectItem value="15days"><div className="flex items-center gap-2"><Calendar className="w-4 h-4 text-orange-600" />Vencen en 15 días</div></SelectItem>
                  <SelectItem value="30days"><div className="flex items-center gap-2"><Calendar className="w-4 h-4 text-red-600" />Vencen en 30 días</div></SelectItem>
                </SelectContent>
              </Select>
              {/* Filtro de sede */}
              <div className="relative">
                <Select value={siteFilterContracts} onValueChange={(v) => { setSiteFilterContracts(v); setCurrentPage(1); }} disabled={hasSingleSite}>
                  <SelectTrigger className={`w-40 ${hasSingleSite ? "opacity-70 cursor-not-allowed bg-slate-100" : ""}`}>
                    <MapPin className="w-3 h-3 mr-1 text-slate-400" />
                    <SelectValue placeholder="Sede" />
                  </SelectTrigger>
                  <SelectContent>
                    {!isSiteRestricted && <SelectItem value="all">Todas las sedes</SelectItem>}
                    {isSiteRestricted && Array.isArray(accessibleSites) && accessibleSites.length > 1 && <SelectItem value="all">Todas (permitidas)</SelectItem>}
                    {sites
                      .filter(s => !isSiteRestricted || (Array.isArray(accessibleSites) && accessibleSites.includes(s.name)))
                      .map(s => <SelectItem key={s.id} value={s.name}>{s.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                {hasSingleSite && (
                  <span className="absolute -top-5 left-0 text-xs text-amber-600 font-medium whitespace-nowrap">🔒 Sede restringida</span>
                )}
              </div>
              {canSign && signatureFilter === "pending" && pendingSignContracts.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  className="text-indigo-600 border-indigo-200"
                  onClick={() => {
                    const visiblePendingIds = filteredContracts.filter(isSignable).map(c => c.id);
                    setSelectedForBulkSign(new Set(visiblePendingIds));
                  }}
                >
                  <Users className="w-4 h-4 mr-1" /> Seleccionar todos pendientes
                </Button>
              )}
              {/* Contador y Paginación inline */}
              <div className="flex items-center gap-3 ml-auto">
              <span className="text-sm text-slate-500 whitespace-nowrap">
                {filteredContracts.length === 0 ? "0 registros" : `${Math.min((currentPage - 1) * PAGE_SIZE + 1, filteredContracts.length)}–${Math.min(currentPage * PAGE_SIZE, filteredContracts.length)} de ${filteredContracts.length}`}
              </span>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="outline" disabled={currentPage === 1} onClick={() => setCurrentPage(p => p - 1)} className="h-8 px-2">‹</Button>
                <span className="text-sm text-slate-600 px-2">{currentPage} / {Math.max(totalPages, 1)}</span>
                <Button size="sm" variant="outline" disabled={currentPage >= Math.max(totalPages, 1)} onClick={() => setCurrentPage(p => p + 1)} className="h-8 px-2">›</Button>
              </div>
              </div>
            </div>

            {isLoading ? (
              <div className="flex justify-center py-12"><div className="w-12 h-12 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" /></div>
            ) : filteredContracts.length === 0 ? (
              <div className="text-center py-12">
                <FileText className="w-16 h-16 text-slate-300 mx-auto mb-4" />
                <p className="text-slate-600">No se encontraron contratos</p>
              </div>
            ) : (
              <div className="space-y-3">
                {paginatedContracts.map(contract => {
                  const emp = allEmployees.find(e => e.id === contract.employee_id);
                  if (!emp) return null;
                  const StatusIcon = getStatusConfig(contract.status).icon;
                  const isPendingSign = isSignable(contract);
                  const isSelected = selectedForBulkSign.has(contract.id);

                  return (
                    <div
                      key={contract.id}
                      className={`p-4 border rounded-lg hover:shadow-md transition-all ${isSelected ? "border-indigo-400 bg-indigo-50/30" : "border-slate-200"}`}
                    >
                      <div className="flex items-start gap-3">
                        {/* Checkbox para firma masiva solo en pendientes */}
                        {canSign && isPendingSign && (
                          <div className="pt-1">
                            <Checkbox
                              checked={isSelected}
                              onCheckedChange={() => toggleBulkSelect(contract.id)}
                            />
                          </div>
                        )}

                        <div className="flex-1 min-w-0">
                          {/* Badges de cabecera */}
                          <div className="flex flex-wrap items-center gap-2 mb-2">
                            <h4 className="font-bold text-slate-900 text-sm">
                              {emp.employee_code} - {emp.first_name} {emp.last_name}
                            </h4>
                            <Badge className={getStatusConfig(contract.status).color}>
                              <StatusIcon className="w-3 h-3 mr-1" />{contract.status}
                            </Badge>
                            <Badge variant="outline">{contract.contract_type}</Badge>
                            {contract.contract_number && (
                              <Badge className="bg-purple-100 text-purple-700">#{contract.contract_number}</Badge>
                            )}
                            {/* Badge de firma digital */}
                            {contract.is_digitally_signed ? (
                              <Badge className="bg-blue-100 text-blue-700 border-blue-200">
                                <PenLine className="w-3 h-3 mr-1" />
                                Firmado digitalmente
                                {contract.digital_signature_date && (() => {
                                  try {
                                    const d = new Date(contract.digital_signature_date);
                                    if (isNaN(d.getTime())) return null;
                                    return (
                                      <span className="ml-1 opacity-75">
                                        · {format(d, "dd/MM/yy HH:mm")}
                                      </span>
                                    );
                                  } catch {
                                    return null;
                                  }
                                })()}
                              </Badge>
                            ) : (
                              <Badge className="bg-amber-100 text-amber-700 border-amber-200">
                                <AlertCircle className="w-3 h-3 mr-1" />Pendiente firma
                              </Badge>
                            )}
                          </div>

                          {/* Info del contrato */}
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                            <div><p className="text-slate-500 text-xs">Cargo</p><p className="font-semibold text-slate-900 truncate">{contract.position}</p></div>
                            <div><p className="text-slate-500 text-xs">Inicio</p><p className="font-semibold text-slate-900">{(() => { try { const dateStr = contract.start_date.split('T')[0]; const d = parseDateLima(dateStr); return isNaN(d?.getTime()) ? "Fecha inválida" : format(d, "dd/MM/yyyy"); } catch { return "Fecha inválida"; } })()}</p></div>
                            {contract.end_date && <div><p className="text-slate-500 text-xs">Fin</p><p className="font-semibold text-slate-900">{(() => { try { const dateStr = contract.end_date.split('T')[0]; const d = parseDateLima(dateStr); return isNaN(d?.getTime()) ? "Fecha inválida" : format(d, "dd/MM/yyyy"); } catch { return "Fecha inválida"; } })()}</p></div>}
                            <div><p className="text-slate-500 text-xs">Remuneración</p><p className="font-semibold text-indigo-600">S/ {Number(contract.salary || 0).toFixed(2)}</p></div>
                          </div>

                          {/* Firmante */}
                          {contract.is_digitally_signed && contract.digital_signature_name && (
                            <p className="text-xs text-blue-600 mt-1">
                              <Shield className="w-3 h-3 inline mr-1" />
                              Firmado por: {contract.digital_signature_name} ({contract.digital_signature_by})
                            </p>
                          )}
                        </div>

                        {/* Acciones */}
                        <div className="flex flex-wrap gap-1.5 ml-2 shrink-0">
                          <Select
                            value={contract.status}
                            onValueChange={(newStatus) => updateStatusMutation.mutate({ id: contract.id, status: newStatus })}
                          >
                            <SelectTrigger className="w-28 h-8 text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="Pendiente">Pendiente</SelectItem>
                              <SelectItem value="Vigente">Vigente</SelectItem>
                              <SelectItem value="Vencido">Vencido</SelectItem>
                              <SelectItem value="Rescindido">Rescindido</SelectItem>
                              <SelectItem value="Renovado">Renovado</SelectItem>
                            </SelectContent>
                          </Select>
                          {contract.is_digitally_signed && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="border-blue-200 text-blue-700 hover:bg-blue-50"
                              onClick={() => setViewingContract(contract)}
                              title="Consultar el contrato firmado y sus datos guardados"
                            >
                              <ScrollText className="w-4 h-4 mr-1" /> Ver firmado
                            </Button>
                          )}
                          <Button size="sm" variant="outline" onClick={() => handleGeneratePDF(contract)} title="Generar PDF">
                            <Download className="w-4 h-4" />
                          </Button>
                          {canManage && (() => {
                            const isSigned = !!contract.is_digitally_signed;
                            return (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isSigned}
                                onClick={() => !isSigned && handleEdit(contract)}
                                title={isSigned ? "Contrato firmado digitalmente, no se puede editar" : "Editar"}
                                className={isSigned ? "opacity-40 cursor-not-allowed" : ""}
                              >
                                <Edit className="w-4 h-4" />
                              </Button>
                            );
                          })()}
                          {canSign && !contract.is_digitally_signed && (
                            <Button
                              size="sm"
                              className="bg-blue-600 hover:bg-blue-700 text-white"
                              onClick={() => handleSignSingle(contract)}
                              title="Firmar digitalmente"
                            >
                              <PenLine className="w-4 h-4 mr-1" /> Firmar
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Form Modal */}
      {showForm && (
        <div
          className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-6 overflow-y-auto"
          onClick={resetForm}
        >
          <Card
            className="max-w-4xl w-full my-8"
            onClick={(e) => e.stopPropagation()}
          >
            <CardHeader className="border-b">
              <div className="flex items-center justify-between">
                <CardTitle className="text-xl font-bold">{editingContract ? "Editar Contrato" : "Nuevo Contrato"}</CardTitle>
                <Button variant="ghost" size="icon" onClick={resetForm}>✕</Button>
              </div>
            </CardHeader>
            <CardContent className="p-6 max-h-[70vh] overflow-y-auto">
              <Tabs defaultValue="basic">
                <TabsList className="grid w-full grid-cols-3 mb-6">
                  <TabsTrigger value="basic">Datos Básicos</TabsTrigger>
                  <TabsTrigger value="work">Condiciones Laborales</TabsTrigger>
                  <TabsTrigger value="details">Detalles</TabsTrigger>
                </TabsList>

                <TabsContent value="basic" className="space-y-4">
                  {editingContract && (
                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                      <span className="text-sm font-medium text-blue-900">N° Contrato: </span>
                      <span className="text-sm font-bold text-blue-700">{formData.contract_number || "N/A"}</span>
                      <p className="text-xs text-blue-600 mt-1">El número se genera automáticamente</p>
                    </div>
                  )}
                  <div>
                    <Label>Empleado *</Label>
                    <Select
                      value={formData.employee_id}
                      onValueChange={(v) => {
                        const emp = allEmployees.find(e => e.id === v);
                        initializeForm(null, emp);
                      }}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Seleccionar empleado" />
                      </SelectTrigger>
                      <SelectContent>
                        <div className="p-2 border-b sticky top-0 bg-white z-10">
                          <Input placeholder="Buscar empleado..." value={employeeSearchTerm} onChange={(e) => setEmployeeSearchTerm(e.target.value)} className="h-8" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} />
                        </div>
                        {allEmployees
                          .filter(emp => emp.status !== "Cesado" || emp.id === formData.employee_id)
                          .filter(emp =>
                            !isSiteRestricted ||
                            (Array.isArray(accessibleSites) && accessibleSites.includes(emp.site))
                          )
                          .filter(emp =>
                            String(emp.first_name || "").toLowerCase().includes(employeeSearchTerm.toLowerCase()) ||
                            String(emp.last_name || "").toLowerCase().includes(employeeSearchTerm.toLowerCase()) ||
                            String(emp.employee_code || "").toLowerCase().includes(employeeSearchTerm.toLowerCase())
                          )
                          .map(emp => (
                            <SelectItem key={emp.id} value={emp.id}>
                              {emp.employee_code} - {emp.first_name} {emp.last_name}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <Label>Tipo de Contrato *</Label>
                      <Select
                        value={formData.contract_type}
                        onValueChange={(v) => {
                          // Al cambiar tipo de contrato, actualizar plantilla sugerida
                          const typeSpecificTemplate = contractTemplates.find(t =>
                            t.contract_types?.includes(v) && t.is_active
                          );
                          setFormData({
                            ...formData,
                            contract_type: v,
                            template_id: typeSpecificTemplate?.id || defaultTemplate?.id || formData.template_id
                          });
                        }}
                      >
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                           {["Indeterminado","Plazo Fijo","Part-Time","Prácticas","SNP"].map(t => (
                             <SelectItem key={t} value={t}>{t}</SelectItem>
                           ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {contractTemplates.length > 0 && (
                      <div>
                        <Label className="flex items-center gap-1">
                          <FileText className="w-4 h-4" />Plantilla *
                        </Label>
                        <Select
                          value={formData.template_id}
                          onValueChange={(v) => setFormData({...formData, template_id: v})}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Seleccionar plantilla" />
                          </SelectTrigger>
                          <SelectContent>
                            {contractTemplates.map(t => (
                              <SelectItem key={t.id} value={t.id}>
                                {t.is_default && <Star className="w-3 h-3 inline mr-1 text-amber-500 fill-amber-500" />}{t.template_name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div><Label>Fecha de Inicio *</Label><Input type="date" value={formData.start_date} onChange={(e) => setFormData({ ...formData, start_date: e.target.value })} /></div>
                    {formData.contract_type !== "Indeterminado" && (
                      <div><Label>Fecha de Fin *</Label><Input type="date" value={formData.end_date} onChange={(e) => setFormData({ ...formData, end_date: e.target.value })} /></div>
                    )}
                    <div><Label>Fecha de Firma</Label><Input type="date" value={formData.signed_date} onChange={(e) => setFormData({ ...formData, signed_date: e.target.value })} /></div>
                  </div>
                  <div>
                    <Label>Estado</Label>
                    <Select value={formData.status} onValueChange={(v) => setFormData({ ...formData, status: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {["Pendiente","Vigente","Vencido","Rescindido","Renovado"].map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {formData.status === "Vigente" && formData.start_date && formData.start_date > todayLima() && (
                      <p className="text-xs text-amber-700 mt-1">
                        El inicio es futuro: se guardará como <strong>Pendiente</strong> y pasará a Vigente en su fecha de inicio.
                      </p>
                    )}
                  </div>
                </TabsContent>

                <TabsContent value="work" className="space-y-4">
                  <div className="grid grid-cols-3 gap-4">
                    <div>
                      <Label>Área/Departamento</Label>
                      <Select value={formData.area_trabajo || ""} onValueChange={(v) => {
                        setAreaSearchTerm("");
                        // Solo resetear unidad y cargo si el área realmente cambia
                        setFormData(prev => ({
                          ...prev,
                          area_trabajo: v,
                          department: v,
                          unidad_trabajo: prev.area_trabajo === v ? prev.unidad_trabajo : "",
                          position: prev.area_trabajo === v ? prev.position : "",
                        }));
                      }}>
                        <SelectTrigger><SelectValue placeholder="Seleccionar área" /></SelectTrigger>
                        <SelectContent>
                          <div className="p-2 border-b sticky top-0 bg-white z-10">
                            <Input placeholder="Buscar..." value={areaSearchTerm} onChange={(e) => setAreaSearchTerm(e.target.value)} className="h-8" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} />
                          </div>
                          {areas.filter(a => a.toLowerCase().includes(areaSearchTerm.toLowerCase())).map(a => <SelectItem key={a} value={a}>{a}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label>Unidad de Trabajo</Label>
                      <Select
                        value={formData.unidad_trabajo || ""}
                        onValueChange={(v) => {
                          setUnidadSearchTerm("");
                          setFormData(prev => ({
                            ...prev,
                            unidad_trabajo: v,
                            position: prev.unidad_trabajo === v ? prev.position : "",
                          }));
                        }}
                        disabled={!formData.area_trabajo}
                      >
                        <SelectTrigger><SelectValue placeholder={formData.area_trabajo ? "Seleccionar unidad" : "Selecciona primero un área"} /></SelectTrigger>
                        <SelectContent>
                          <div className="p-2 border-b sticky top-0 bg-white z-10">
                            <Input placeholder="Buscar..." value={unidadSearchTerm} onChange={(e) => setUnidadSearchTerm(e.target.value)} className="h-8" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} />
                          </div>
                          {unidadesForArea.filter(u => u.toLowerCase().includes(unidadSearchTerm.toLowerCase())).map(u => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label>Cargo *</Label>
                      <Select
                        value={formData.position || ""}
                        onValueChange={(v) => { setCargoSearchTerm(""); setFormData(prev => ({ ...prev, position: v })); }}
                        disabled={!formData.unidad_trabajo}
                      >
                        <SelectTrigger><SelectValue placeholder={formData.unidad_trabajo ? "Seleccionar cargo" : "Selecciona primero una unidad"} /></SelectTrigger>
                        <SelectContent>
                          <div className="p-2 border-b sticky top-0 bg-white z-10">
                            <Input placeholder="Buscar..." value={cargoSearchTerm} onChange={(e) => setCargoSearchTerm(e.target.value)} className="h-8" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} />
                          </div>
                          {cargosForUnidad.filter(c => c.toLowerCase().includes(cargoSearchTerm.toLowerCase())).map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div>
                    <Label>Sede</Label>
                    <Select value={formData.work_location} onValueChange={(v) => setFormData({ ...formData, work_location: v })}>
                      <SelectTrigger><SelectValue placeholder="Seleccionar sede" /></SelectTrigger>
                      <SelectContent>
                        <div className="p-2 border-b"><Input placeholder="Buscar..." value={siteSearchTerm} onChange={(e) => setSiteSearchTerm(e.target.value)} className="h-8" onClick={(e) => e.stopPropagation()} /></div>
                        {sites.filter(s => s.name.toLowerCase().includes(siteSearchTerm.toLowerCase())).map(s => <SelectItem key={s.id} value={s.name}>{s.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div><Label>Remuneración (S/) *</Label><Input type="number" step="0.01" value={formData.salary} onChange={(e) => setFormData({ ...formData, salary: e.target.value })} /></div>
                    <div><Label>Horas Semanales</Label><Input type="number" value={formData.weekly_hours} onChange={(e) => setFormData({ ...formData, weekly_hours: parseInt(e.target.value) })} /></div>
                    <div><Label>Período de Prueba (días)</Label><Input type="number" value={formData.trial_period_days} onChange={(e) => setFormData({ ...formData, trial_period_days: parseInt(e.target.value) })} /></div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div><Label>Costo Actividad (S/)</Label><Input type="number" step="0.01" min="0" placeholder="0.00" value={formData.activity_cost} onChange={(e) => setFormData({ ...formData, activity_cost: e.target.value })} /></div>
                    <div><Label>Costo Alimento (S/)</Label><Input type="number" step="0.01" min="0" placeholder="0.00" value={formData.food_cost} onChange={(e) => setFormData({ ...formData, food_cost: e.target.value })} /></div>
                    <div><Label>Costo Movilidad (S/)</Label><Input type="number" step="0.01" min="0" placeholder="0.00" value={formData.transport_cost} onChange={(e) => setFormData({ ...formData, transport_cost: e.target.value })} /></div>
                  </div>
                  {editingContract && (() => {
                    const contractCostsZero =
                      (!editingContract.activity_cost || Number(editingContract.activity_cost) === 0) &&
                      (!editingContract.food_cost || Number(editingContract.food_cost) === 0) &&
                      (!editingContract.transport_cost || Number(editingContract.transport_cost) === 0);
                    const linkedEmp = allEmployees.find(e => e.id === editingContract.employee_id);
                    const empHasCost = linkedEmp &&
                      (Number(linkedEmp.activity_cost) > 0 ||
                       Number(linkedEmp.food_cost) > 0 ||
                       Number(linkedEmp.transport_cost) > 0);
                    if (contractCostsZero && empHasCost) {
                      return (
                        <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                          <p className="text-sm text-amber-800">
                            Este contrato no tiene costos adicionales registrados, pero la ficha actual del empleado sí contiene valores. Verifica los importes antes de guardar.
                          </p>
                        </div>
                      );
                    }
                    return null;
                  })()}

                  <div><Label>Horario de Trabajo</Label><Input value={formData.work_schedule} onChange={(e) => setFormData({ ...formData, work_schedule: e.target.value })} placeholder="Ej: Lunes a Viernes de 9:00 AM a 6:00 PM" /></div>
                  {formData.contract_type !== "Indeterminado" && (
                    <div className="flex items-center gap-2">
                      <input type="checkbox" id="renewable" checked={formData.renewable} onChange={(e) => setFormData({ ...formData, renewable: e.target.checked })} className="w-4 h-4 rounded" />
                      <label htmlFor="renewable" className="text-sm">Contrato Renovable</label>
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="details" className="space-y-4">
                  <div><Label>Funciones y Responsabilidades</Label><Textarea value={formData.functions} onChange={(e) => setFormData({ ...formData, functions: e.target.value })} rows={4} placeholder="Describe las funciones del cargo..." /></div>
                  <div><Label>Beneficios Adicionales</Label><Textarea value={formData.benefits} onChange={(e) => setFormData({ ...formData, benefits: e.target.value })} rows={3} placeholder="Seguro médico, bono..." /></div>
                  <div><Label>Notas</Label><Textarea value={formData.notes} onChange={(e) => setFormData({ ...formData, notes: e.target.value })} rows={3} placeholder="Observaciones adicionales..." /></div>
                </TabsContent>
              </Tabs>

              <div className="flex gap-3 mt-6 pt-6 border-t">
                <Button variant="outline" className="flex-1" onClick={resetForm}>Cancelar</Button>
                <Button className="flex-1 bg-indigo-600 hover:bg-indigo-700" onClick={handleSubmit} disabled={createContractMutation.isPending || updateContractMutation.isPending}>
                  {editingContract ? "Actualizar" : "Crear"} Contrato
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Consulta de contrato firmado (solo lectura) */}
      {viewingContract && (
        <SignedContractViewer
          contract={viewingContract}
          employee={allEmployees.find(e => e.id === viewingContract.employee_id) || null}
          template={contractTemplates.find(t => t.id === viewingContract.template_id) || null}
          companyInfo={companyInfo || null}
          onClose={() => setViewingContract(null)}
        />
      )}

      {/* Corrección revisable de estados por fecha */}
      <ContractStatusCorrectionModal
        open={showStatusReview}
        onClose={() => setShowStatusReview(false)}
        onApplied={() => queryClient.invalidateQueries({ queryKey: ["contracts"] })}
      />

      {/* Conflict Modal */}
      {conflictingContract && (
        <div
          className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-[60] p-6"
          onClick={() => setConflictingContract(null)}
        >
          <Card
            className="max-w-lg w-full"
            onClick={(e) => e.stopPropagation()}
          >
            <CardHeader className="border-b bg-amber-50">
              <div className="flex items-start gap-3">
                <div className="p-2 bg-amber-100 rounded-lg"><AlertCircle className="w-6 h-6 text-amber-600" /></div>
                <div>
                  <CardTitle className="text-xl font-bold">Fechas superpuestas</CardTitle>
                  <p className="text-sm text-slate-600 mt-1">El nuevo contrato se superpone con un contrato activo del mismo trabajador</p>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-6">
              <div className="mb-6 p-4 bg-slate-50 rounded-lg">
                <p className="text-sm text-slate-600 mb-2">Contrato actual:</p>
                <p className="font-semibold">{conflictingContract.position} - {conflictingContract.contract_type}</p>
                <p className="text-sm text-slate-600">Inicio: {(() => { try { const dateStr = conflictingContract.start_date.split('T')[0]; const d = parseDateLima(dateStr); return isNaN(d?.getTime()) ? "Fecha inválida" : format(d, "dd/MM/yyyy"); } catch { return "Fecha inválida"; } })()}</p>
                <p className="text-sm text-slate-600">Remuneración: S/ {Number((conflictingContract.salary || 0)).toFixed(2)}</p>
              </div>
              <p className="text-sm text-slate-700 mb-4">
                Los períodos se superponen. Define el estado del contrato actual para continuar:
              </p>
              <div className="space-y-3">
                {[{ label: "Marcar como Vencido", value: "Vencido", cls: "text-red-700 border-red-200 bg-red-50 hover:bg-red-100" },
                  { label: "Marcar como Rescindido", value: "Rescindido", cls: "text-gray-700 border-gray-200 bg-gray-50 hover:bg-gray-100" }].map(({ label, value, cls }) => (
                  <Button key={value} className={`w-full justify-start ${cls}`} variant="outline" onClick={() => handleResolveConflict(value)}>{label}</Button>
                ))}
              </div>
              <div className="mt-4 pt-4 border-t"><Button variant="outline" className="w-full" onClick={() => setConflictingContract(null)}>Cancelar</Button></div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Confirm Sign Modal */}
      {confirmSign && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[60] p-6" onClick={() => { setConfirmSign(null); setSignatureImageUrl(""); }}>
          <Card className="max-w-md w-full" onClick={(e) => e.stopPropagation()}>
            <CardHeader className="border-b bg-blue-50">
              <div className="flex items-start gap-3">
                <div className="p-2 bg-blue-100 rounded-lg"><PenLine className="w-6 h-6 text-blue-600" /></div>
                <div>
                  <CardTitle className="text-xl font-bold">Confirmar Firma Digital</CardTitle>
                  <p className="text-sm text-slate-600 mt-1">
                    {confirmSign.mode === 'single'
                      ? `Contrato ${confirmSign.contract?.contract_number}`
                      : `${selectedForBulkSign.size} contrato(s) seleccionado(s)`}
                  </p>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-6 space-y-4">
              <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg">
                <p className="text-sm text-blue-900 font-medium mb-1">Representante Legal (Firmante):</p>
                <p className="text-sm text-blue-800">{companyInfo?.legal_representative || "No configurado"}</p>
                <p className="text-xs text-blue-700">DNI: {companyInfo?.legal_representative_dni || "-"} · {companyInfo?.legal_representative_position || ""}</p>
                <p className="text-xs text-blue-600 mt-1">Fecha y hora: {new Date().toLocaleString("es-PE", { timeZone: "America/Lima" })}</p>
              </div>

              {/* Firma del Representante Legal */}
              <div>
                <Label className="text-sm font-medium text-slate-700 mb-2 block">
                  Firma del Representante Legal
                </Label>
                {signatureImageUrl ? (
                  <div className="border border-green-200 rounded-lg p-3 bg-green-50 flex items-center gap-3">
                    <img src={getPublicAssetUrl(signatureImageUrl)} alt="Firma" className="h-16 object-contain bg-white border border-slate-200 rounded px-2" />
                    <div className="flex-1">
                      <p className="text-xs font-semibold text-green-800">Firma registrada</p>
                      <p className="text-xs text-green-700">{companyInfo?.legal_representative}</p>
                      <p className="text-xs text-green-600">DNI: {companyInfo?.legal_representative_dni}</p>
                    </div>
                  </div>
                ) : (
                  <div className="border border-amber-200 bg-amber-50 rounded-lg p-3 text-sm text-amber-800">
                    No hay firma registrada. Configure la firma en <strong>Información de la Empresa → Representante Legal</strong>.
                  </div>
                )}
              </div>

              <p className="text-sm text-slate-700">
                Al confirmar, se registrará la firma digital de forma permanente en {confirmSign.mode === 'single' ? 'este contrato' : 'todos los contratos seleccionados'}.
                Esta acción no puede deshacerse.
              </p>
              <div className="flex gap-3">
                <Button variant="outline" className="flex-1" onClick={() => { setConfirmSign(null); setSignatureImageUrl(""); }}>Cancelar</Button>
                <Button className="flex-1 bg-blue-600 hover:bg-blue-700" onClick={handleConfirmSign} disabled={isBulkSigning || signContractMutation.isPending}>
                  {isBulkSigning ? "Firmando..." : <><PenLine className="w-4 h-4 mr-2" /> Confirmar Firma</>}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

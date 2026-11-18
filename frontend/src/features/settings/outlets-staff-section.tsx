import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Store,
  Users,
  Truck,
  Monitor,
  Plus,
  Trash2,
  Check,
  Star,
  MapPin,
  UserCheck,
  RotateCcw,
} from "lucide-react";
import {
  Badge,
  Button,
  EmptyState,
  FormDialog,
  ConfirmDialog,
  RHFField,
  InlineAlert,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "../../design-system";
import { SettingsSection } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { organizationPayload } from "./schemas";
import { canManage } from "../../auth/permissions";
import { isSettingEnabled, RETAIL_MODULES } from "./settings-registry";
import {
  parseRetailStaffConfig,
  writeRetailStaffConfig,
  type RetailStaffConfig,
  type VehicleItem,
} from "../../domain/outlets-staff";

const outletSchema = z.object({
  name: z.string().trim().min(1, "Outlet name is required").max(60, "Max 60 characters"),
});
type OutletFormData = z.infer<typeof outletSchema>;

const salespersonSchema = z.object({
  name: z.string().trim().min(1, "Salesperson name is required").max(60, "Max 60 characters"),
});
type SalespersonFormData = z.infer<typeof salespersonSchema>;

const vehicleSchema = z.object({
  name: z.string().trim().min(1, "Vehicle name or plate number is required").max(60, "Max 60 characters"),
  hint: z.string().trim().max(100, "Max 100 characters").optional(),
});
type VehicleFormData = z.infer<typeof vehicleSchema>;

function OutletsStaffContent() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const action = useResourceAction();
  const manage = canManage(role);

  const config = parseRetailStaffConfig(organization.meta_json);

  const [activeTab, setActiveTab] = useState("outlets");
  const [addingOutlet, setAddingOutlet] = useState(false);
  const [addingSalesperson, setAddingSalesperson] = useState(false);
  const [addingVehicle, setAddingVehicle] = useState(false);
  const [deletingOutlet, setDeletingOutlet] = useState<string | null>(null);
  const [deletingSalesperson, setDeletingSalesperson] = useState<string | null>(null);
  const [deletingVehicle, setDeletingVehicle] = useState<string | null>(null);

  // Terminal workstation local storage state
  const outletStorageKey = `rook:active_outlet:${organization.id}`;
  const staffStorageKey = `rook:active_salesperson:${organization.id}`;
  const vehicleStorageKey = `rook:active_vehicle:${organization.id}`;

  const [deviceOutlet, setDeviceOutlet] = useState<string>(() => {
    try {
      return localStorage.getItem(outletStorageKey) ?? "";
    } catch {
      return "";
    }
  });
  const [deviceStaff, setDeviceStaff] = useState<string>(() => {
    try {
      return localStorage.getItem(staffStorageKey) ?? "";
    } catch {
      return "";
    }
  });
  const [deviceVehicle, setDeviceVehicle] = useState<string>(() => {
    try {
      return localStorage.getItem(vehicleStorageKey) ?? "";
    } catch {
      return "";
    }
  });
  const [deviceSavedNotice, setDeviceSavedNotice] = useState<string | null>(null);

  function saveDeviceSettings(outlet: string, staff: string, vehicle: string) {
    try {
      if (outlet) localStorage.setItem(outletStorageKey, outlet);
      else localStorage.removeItem(outletStorageKey);

      if (staff) localStorage.setItem(staffStorageKey, staff);
      else localStorage.removeItem(staffStorageKey);

      if (vehicle) localStorage.setItem(vehicleStorageKey, vehicle);
      else localStorage.removeItem(vehicleStorageKey);

      setDeviceOutlet(outlet);
      setDeviceStaff(staff);
      setDeviceVehicle(vehicle);
      setDeviceSavedNotice("Workstation defaults updated for this browser.");
      setTimeout(() => setDeviceSavedNotice(null), 3000);
    } catch {
      // ignore
    }
  }

  function resetDeviceSettings() {
    try {
      localStorage.removeItem(outletStorageKey);
      localStorage.removeItem(staffStorageKey);
      localStorage.removeItem(vehicleStorageKey);
      setDeviceOutlet("");
      setDeviceStaff("");
      setDeviceVehicle("");
      setDeviceSavedNotice("Reset to organization defaults.");
      setTimeout(() => setDeviceSavedNotice(null), 3000);
    } catch {
      // ignore
    }
  }

  const outletForm = useForm<OutletFormData>({
    resolver: zodResolver(outletSchema),
    defaultValues: { name: "" },
  });

  const salespersonForm = useForm<SalespersonFormData>({
    resolver: zodResolver(salespersonSchema),
    defaultValues: { name: "" },
  });

  const vehicleForm = useForm<VehicleFormData>({
    resolver: zodResolver(vehicleSchema),
    defaultValues: { name: "", hint: "" },
  });

  async function updateConfig(patch: Partial<RetailStaffConfig>, notice: string) {
    const nextMeta = writeRetailStaffConfig(organization.meta_json, patch);
    return action.run(
      () =>
        settingsApi.saveOrganization(
          store.api,
          context,
          organizationPayload(organization, { meta_json: nextMeta }),
        ),
      ["organization"],
      notice,
    );
  }

  async function handleAddOutlet(data: OutletFormData) {
    const trimmed = data.name.trim();
    if (config.outlets.some((o) => o.toLowerCase() === trimmed.toLowerCase())) {
      outletForm.setError("name", { message: "An outlet with this name already exists" });
      return;
    }
    const nextOutlets = [...config.outlets, trimmed];
    const patch: Partial<RetailStaffConfig> = { outlets: nextOutlets };
    if (!config.default_outlet) {
      patch.default_outlet = trimmed;
    }
    const ok = await updateConfig(patch, `Outlet "${trimmed}" added.`);
    if (ok) {
      outletForm.reset({ name: "" });
      setAddingOutlet(false);
    }
  }

  async function handleAddSalesperson(data: SalespersonFormData) {
    const trimmed = data.name.trim();
    if (config.salespersons.some((s) => s.toLowerCase() === trimmed.toLowerCase())) {
      salespersonForm.setError("name", { message: "A salesperson with this name already exists" });
      return;
    }
    const nextSalespersons = [...config.salespersons, trimmed];
    const patch: Partial<RetailStaffConfig> = { salespersons: nextSalespersons };
    if (!config.default_salesperson) {
      patch.default_salesperson = trimmed;
    }
    const ok = await updateConfig(patch, `Salesperson "${trimmed}" added.`);
    if (ok) {
      salespersonForm.reset({ name: "" });
      setAddingSalesperson(false);
    }
  }

  async function handleAddVehicle(data: VehicleFormData) {
    const trimmedName = data.name.trim();
    const trimmedHint = data.hint?.trim() || undefined;
    if (config.vehicles.some((v) => v.name.toLowerCase() === trimmedName.toLowerCase())) {
      vehicleForm.setError("name", { message: "A vehicle with this name already exists" });
      return;
    }
    const nextVehicles: VehicleItem[] = [
      ...config.vehicles,
      { name: trimmedName, hint: trimmedHint },
    ];
    const patch: Partial<RetailStaffConfig> = { vehicles: nextVehicles };
    if (!config.default_vehicle) {
      patch.default_vehicle = trimmedName;
    }
    const ok = await updateConfig(patch, `Vehicle "${trimmedName}" added.`);
    if (ok) {
      vehicleForm.reset({ name: "", hint: "" });
      setAddingVehicle(false);
    }
  }

  async function handleSetDefaultOutlet(name: string) {
    await updateConfig({ default_outlet: name }, `Default outlet set to "${name}".`);
  }

  async function handleSetDefaultSalesperson(name: string) {
    await updateConfig({ default_salesperson: name }, `Default salesperson set to "${name}".`);
  }

  async function handleSetDefaultVehicle(name: string) {
    await updateConfig({ default_vehicle: name }, `Default vehicle set to "${name}".`);
  }

  async function handleDeleteOutlet(name: string) {
    const nextOutlets = config.outlets.filter((o) => o !== name);
    const patch: Partial<RetailStaffConfig> = { outlets: nextOutlets };
    if (config.default_outlet === name) {
      patch.default_outlet = nextOutlets[0] ?? "";
    }
    const ok = await updateConfig(patch, `Outlet "${name}" removed.`);
    if (ok) setDeletingOutlet(null);
  }

  async function handleDeleteSalesperson(name: string) {
    const nextStaff = config.salespersons.filter((s) => s !== name);
    const patch: Partial<RetailStaffConfig> = { salespersons: nextStaff };
    if (config.default_salesperson === name) {
      patch.default_salesperson = nextStaff[0] ?? "";
    }
    const ok = await updateConfig(patch, `Salesperson "${name}" removed.`);
    if (ok) setDeletingSalesperson(null);
  }

  async function handleDeleteVehicle(name: string) {
    const nextVehicles = config.vehicles.filter((v) => v.name !== name);
    const patch: Partial<RetailStaffConfig> = { vehicles: nextVehicles };
    if (config.default_vehicle === name) {
      patch.default_vehicle = nextVehicles[0]?.name ?? "";
    }
    const ok = await updateConfig(patch, `Vehicle "${name}" removed.`);
    if (ok) setDeletingVehicle(null);
  }

  return (
    <div className="settings-section-stack">
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList label="Outlets and logistics tabs">
          <TabsTrigger value="outlets" count={config.outlets.length}>
            Outlets & Counters
          </TabsTrigger>
          <TabsTrigger value="staff" count={config.salespersons.length}>
            Sales Staff
          </TabsTrigger>
          <TabsTrigger value="vehicles" count={config.vehicles.length}>
            Delivery Vehicles
          </TabsTrigger>
          <TabsTrigger value="terminal">
            This Workstation
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Outlets & Counters */}
        <TabsContent value="outlets">
          <SettingsSection
            title="Outlets & Counters"
            description="Physical branch locations, sales desks, and billing counters. The default outlet is automatically selected when recording any sale."
            actions={
              manage && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    outletForm.reset({ name: "" });
                    setAddingOutlet(true);
                  }}
                >
                  <Plus aria-hidden="true" />
                  Add outlet
                </Button>
              )
            }
          >
            <div className="flex flex-col gap-2">
              {config.outlets.length === 0 ? (
                <div className="p-4 border border-dashed rounded-lg text-center text-muted text-sm bg-subtle">
                  <MapPin className="mx-auto size-6 text-muted mb-1" aria-hidden="true" />
                  <p className="font-medium text-foreground">No custom outlets configured</p>
                  <p className="text-xs text-muted">
                    Sales will default to your organization headquarters or prompt cashiers for store name.
                  </p>
                  {manage && (
                    <div className="pt-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          outletForm.reset({ name: "Main Store" });
                          setAddingOutlet(true);
                        }}
                      >
                        Add &ldquo;Main Store&rdquo;
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="border rounded-lg divide-y bg-surface overflow-hidden">
                  {config.outlets.map((outlet) => {
                    const isDefault = config.default_outlet === outlet;
                    return (
                      <div
                        key={outlet}
                        className="flex items-center justify-between p-3 text-sm hover:bg-subtle transition-colors"
                      >
                        <div className="flex items-center gap-3">
                          <Store className="size-4 text-muted" aria-hidden="true" />
                          <span className="font-medium text-foreground">{outlet}</span>
                          {isDefault && (
                            <Badge tone="success">
                              <Check className="size-3 mr-1" aria-hidden="true" />
                              Default Outlet
                            </Badge>
                          )}
                        </div>
                        {manage && (
                          <div className="flex items-center gap-2">
                            {!isDefault && (
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => void handleSetDefaultOutlet(outlet)}
                                pending={action.pending}
                              >
                                <Star className="size-3.5 mr-1" aria-hidden="true" />
                                Set as default
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => setDeletingOutlet(outlet)}
                              aria-label={`Delete outlet ${outlet}`}
                            >
                              <Trash2 className="size-3.5 text-muted hover:text-danger" aria-hidden="true" />
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </SettingsSection>
        </TabsContent>

        {/* Tab 2: Salespersons & Cashiers */}
        <TabsContent value="staff">
          <SettingsSection
            title="Salespersons & Cashiers"
            description="Cashiers, sales reps, and counter attendants. The default salesperson is pre-populated in every sale receipt."
            actions={
              manage && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    salespersonForm.reset({ name: "" });
                    setAddingSalesperson(true);
                  }}
                >
                  <Plus aria-hidden="true" />
                  Add salesperson
                </Button>
              )
            }
          >
            <div className="flex flex-col gap-2">
              {config.salespersons.length === 0 ? (
                <div className="p-4 border border-dashed rounded-lg text-center text-muted text-sm bg-subtle">
                  <Users className="mx-auto size-6 text-muted mb-1" aria-hidden="true" />
                  <p className="font-medium text-foreground">No sales staff configured</p>
                  <p className="text-xs text-muted">
                    Add staff names here so cashiers can be credited on sales and receipts automatically.
                  </p>
                </div>
              ) : (
                <div className="border rounded-lg divide-y bg-surface overflow-hidden">
                  {config.salespersons.map((staff) => {
                    const isDefault = config.default_salesperson === staff;
                    return (
                      <div
                        key={staff}
                        className="flex items-center justify-between p-3 text-sm hover:bg-subtle transition-colors"
                      >
                        <div className="flex items-center gap-3">
                          <UserCheck className="size-4 text-muted" aria-hidden="true" />
                          <span className="font-medium text-foreground">{staff}</span>
                          {isDefault && (
                            <Badge tone="success">
                              <Check className="size-3 mr-1" aria-hidden="true" />
                              Default Attendant
                            </Badge>
                          )}
                        </div>
                        {manage && (
                          <div className="flex items-center gap-2">
                            {!isDefault && (
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => void handleSetDefaultSalesperson(staff)}
                                pending={action.pending}
                              >
                                <Star className="size-3.5 mr-1" aria-hidden="true" />
                                Set as default
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => setDeletingSalesperson(staff)}
                              aria-label={`Delete salesperson ${staff}`}
                            >
                              <Trash2 className="size-3.5 text-muted hover:text-danger" aria-hidden="true" />
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </SettingsSection>
        </TabsContent>

        {/* Tab 3: Delivery Vehicles (Zoho screenshot layout) */}
        <TabsContent value="vehicles">
          <SettingsSection
            title="Delivery Vehicles & Transport"
            description="Manage your delivery vehicles, tempos, and dispatch vans. Assigned vehicles appear on sales, receipts, and delivery challans."
            actions={
              manage && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    vehicleForm.reset({ name: "", hint: "" });
                    setAddingVehicle(true);
                  }}
                >
                  <Plus aria-hidden="true" />
                  New vehicle
                </Button>
              )
            }
          >
            <div className="flex flex-col gap-2">
              {config.vehicles.length === 0 ? (
                <div className="p-4 border border-dashed rounded-lg text-center text-muted text-sm bg-subtle">
                  <Truck className="mx-auto size-6 text-muted mb-1" aria-hidden="true" />
                  <p className="font-medium text-foreground">No delivery vehicles configured</p>
                  <p className="text-xs text-muted">
                    Add delivery vans, trucks, or local autos to track dispatch and print vehicle details on bills.
                  </p>
                  {manage && (
                    <div className="pt-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          vehicleForm.reset({
                            name: "Tata Ace (KA-05-1234)",
                            hint: "Driver Ramesh",
                          });
                          setAddingVehicle(true);
                        }}
                      >
                        Add sample vehicle
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="border rounded-lg divide-y bg-surface overflow-hidden">
                  {config.vehicles.map((v) => {
                    const isDefault = config.default_vehicle === v.name;
                    return (
                      <div
                        key={v.name}
                        className="flex items-center justify-between p-3 text-sm hover:bg-subtle transition-colors"
                      >
                        <div className="flex items-center gap-3">
                          <Truck className="size-4 text-muted" aria-hidden="true" />
                          <div className="flex flex-col">
                            <span className="font-medium text-foreground">{v.name}</span>
                            {v.hint && <span className="text-xs text-muted">{v.hint}</span>}
                          </div>
                          {isDefault && (
                            <Badge tone="success">
                              <Check className="size-3 mr-1" aria-hidden="true" />
                              Default Vehicle
                            </Badge>
                          )}
                        </div>
                        {manage && (
                          <div className="flex items-center gap-2">
                            {!isDefault && (
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => void handleSetDefaultVehicle(v.name)}
                                pending={action.pending}
                              >
                                <Star className="size-3.5 mr-1" aria-hidden="true" />
                                Set as default
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => setDeletingVehicle(v.name)}
                              aria-label={`Delete vehicle ${v.name}`}
                            >
                              <Trash2 className="size-3.5 text-muted hover:text-danger" aria-hidden="true" />
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </SettingsSection>
        </TabsContent>

        {/* Tab 4: This Workstation / Terminal Station */}
        <TabsContent value="terminal">
          <SettingsSection
            title="This Workstation Settings"
            description="Configure which counter, cashier, and vehicle are remembered on this physical computer. Changes apply only to this browser."
          >
            <div className="flex flex-col gap-4 w-full">
              {deviceSavedNotice && (
                <InlineAlert tone="success">{deviceSavedNotice}</InlineAlert>
              )}

              <div className="p-3 border rounded-lg bg-surface flex flex-col gap-3">
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <Monitor className="size-4 text-brand" aria-hidden="true" />
                  <span>Workstation Counter Station</span>
                </div>
                <p className="text-xs text-muted">
                  Select which outlet or billing desk this computer operates. When anyone creates a sale on this computer, it will automatically default to this counter.
                </p>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="device-outlet-select" className="text-xs font-medium text-foreground">
                    Active Counter on this PC:
                  </label>
                  <select
                    id="device-outlet-select"
                    className="select-input text-sm p-2 border rounded-md bg-surface text-foreground"
                    value={deviceOutlet || config.default_outlet || ""}
                    onChange={(e) =>
                      saveDeviceSettings(e.target.value, deviceStaff, deviceVehicle)
                    }
                  >
                    <option value="">(None - prompt each time)</option>
                    {config.outlets.map((o) => (
                      <option key={o} value={o}>
                        {o} {config.default_outlet === o ? "(Org Default)" : ""}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1.5 pt-2">
                  <label htmlFor="device-staff-select" className="text-xs font-medium text-foreground">
                    Active Salesperson / Cashier:
                  </label>
                  <select
                    id="device-staff-select"
                    className="select-input text-sm p-2 border rounded-md bg-surface text-foreground"
                    value={deviceStaff || config.default_salesperson || ""}
                    onChange={(e) =>
                      saveDeviceSettings(deviceOutlet, e.target.value, deviceVehicle)
                    }
                  >
                    <option value="">(None - prompt each time)</option>
                    {config.salespersons.map((s) => (
                      <option key={s} value={s}>
                        {s} {config.default_salesperson === s ? "(Org Default)" : ""}
                      </option>
                    ))}
                  </select>
                </div>

                {config.vehicles.length > 0 && (
                  <div className="flex flex-col gap-1.5 pt-2">
                    <label htmlFor="device-vehicle-select" className="text-xs font-medium text-foreground">
                      Active Delivery Vehicle:
                    </label>
                    <select
                      id="device-vehicle-select"
                      className="select-input text-sm p-2 border rounded-md bg-surface text-foreground"
                      value={deviceVehicle || config.default_vehicle || ""}
                      onChange={(e) =>
                        saveDeviceSettings(deviceOutlet, deviceStaff, e.target.value)
                      }
                    >
                      <option value="">(None - prompt each time)</option>
                      {config.vehicles.map((v) => (
                        <option key={v.name} value={v.name}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="pt-2 flex items-center justify-between border-t border-border mt-2">
                  <span className="text-xs text-muted">
                    {deviceOutlet || deviceStaff
                      ? "Custom terminal station active"
                      : "Using organization-wide defaults"}
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={resetDeviceSettings}
                  >
                    <RotateCcw className="size-3 mr-1" aria-hidden="true" />
                    Reset to org defaults
                  </Button>
                </div>
              </div>
            </div>
          </SettingsSection>
        </TabsContent>
      </Tabs>

      {/* Add Outlet Dialog */}
      <FormDialog
        open={addingOutlet}
        title="Add Outlet / Counter"
        description="Enter the branch location, counter number, or outlet name."
        submitLabel="Add outlet"
        pending={action.pending}
        onOpenChange={(open) => !open && setAddingOutlet(false)}
        onSubmit={outletForm.handleSubmit(handleAddOutlet)}
      >
        <RHFField
          control={outletForm.control}
          name="name"
          label="Outlet Name"
          required
          inputProps={{
            placeholder: "e.g. Main Store, Outlet 2, Counter A",
            autoFocus: true,
          }}
        />
      </FormDialog>

      {/* Add Salesperson Dialog */}
      <FormDialog
        open={addingSalesperson}
        title="Add Salesperson / Staff"
        description="Enter the staff member, sales rep, or cashier name."
        submitLabel="Add staff"
        pending={action.pending}
        onOpenChange={(open) => !open && setAddingSalesperson(false)}
        onSubmit={salespersonForm.handleSubmit(handleAddSalesperson)}
      >
        <RHFField
          control={salespersonForm.control}
          name="name"
          label="Salesperson Name"
          required
          inputProps={{
            placeholder: "e.g. Nikith, Cashier 1, Store Staff",
            autoFocus: true,
          }}
        />
      </FormDialog>

      {/* Add Vehicle Dialog */}
      <FormDialog
        open={addingVehicle}
        title="Add Delivery Vehicle"
        description="Enter the vehicle name or license plate and optional driver details."
        submitLabel="Add vehicle"
        pending={action.pending}
        onOpenChange={(open) => !open && setAddingVehicle(false)}
        onSubmit={vehicleForm.handleSubmit(handleAddVehicle)}
      >
        <RHFField
          control={vehicleForm.control}
          name="name"
          label="Vehicle Name / Plate Number"
          required
          inputProps={{
            placeholder: "e.g. Tata Ace (KA-05-MN-1234), Delivery Auto",
            autoFocus: true,
          }}
        />
        <RHFField
          control={vehicleForm.control}
          name="hint"
          label="Driver Details / Notes"
          inputProps={{
            placeholder: "e.g. Driver: Ramesh (9876543210)",
          }}
        />
      </FormDialog>

      {/* Delete Outlet Confirm */}
      <ConfirmDialog
        open={deletingOutlet !== null}
        title="Remove outlet?"
        description={`Are you sure you want to remove outlet "${deletingOutlet}"? Existing sales will not be modified.`}
        confirmLabel="Remove outlet"
        destructive
        onOpenChange={(open) => !open && setDeletingOutlet(null)}
        onConfirm={() => {
          if (deletingOutlet) void handleDeleteOutlet(deletingOutlet);
        }}
      />

      {/* Delete Salesperson Confirm */}
      <ConfirmDialog
        open={deletingSalesperson !== null}
        title="Remove salesperson?"
        description={`Are you sure you want to remove "${deletingSalesperson}"? Existing sales will not be modified.`}
        confirmLabel="Remove salesperson"
        destructive
        onOpenChange={(open) => !open && setDeletingSalesperson(null)}
        onConfirm={() => {
          if (deletingSalesperson) void handleDeleteSalesperson(deletingSalesperson);
        }}
      />

      {/* Delete Vehicle Confirm */}
      <ConfirmDialog
        open={deletingVehicle !== null}
        title="Remove vehicle?"
        description={`Are you sure you want to remove "${deletingVehicle}"? Existing sales will not be modified.`}
        confirmLabel="Remove vehicle"
        destructive
        onOpenChange={(open) => !open && setDeletingVehicle(null)}
        onConfirm={() => {
          if (deletingVehicle) void handleDeleteVehicle(deletingVehicle);
        }}
      />
    </div>
  );
}

export function OutletsStaffSection() {
  const { modules } = useWorkspace();
  const isEnabled = isSettingEnabled({ requiredModules: RETAIL_MODULES }, modules);
  if (!isEnabled) {
    return (
      <EmptyState
        title="This module is not enabled"
        description="Outlets, billing counters, sales staff, and delivery vehicles are only available when retail and sales operations are enabled. You can enable them under Modules & Features."
      />
    );
  }

  return <OutletsStaffContent />;
}

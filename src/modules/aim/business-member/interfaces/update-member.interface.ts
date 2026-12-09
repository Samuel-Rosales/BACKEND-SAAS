export interface UpdateMemberInterface {
    name?: string;
    roleId?: number;
    isActive?: boolean; // Para "despedirlo" sin borrar el historial
    commissionPercentage?: number;
}
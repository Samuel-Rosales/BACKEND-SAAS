export interface CreateRoleDto {
  name: string;
  code?: string; // Opcional: si no se envía, se autogenera desde el nombre en español
  permissions?: string[];
}

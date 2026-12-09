import { v2 as cloudinary } from 'cloudinary';

export interface CloudinaryEnvConfig {
    cloudName: string;
    apiKey: string;
    apiSecret: string;
}

/**
 * Lee las variables de entorno requeridas para operar con Cloudinary.
 */
export function getCloudinaryConfig(): CloudinaryEnvConfig | null {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;

    if (!cloudName || !apiKey || !apiSecret) return null;
    return { cloudName, apiKey, apiSecret };
}

/**
 * Extrae el public_id desde una URL de Cloudinary perteneciente al cloud configurado.
 */
export function extractCloudinaryPublicIdFromUrl(imageUrl: string, cloudName: string): string | null {
    if (!imageUrl.includes(`res.cloudinary.com/${cloudName}/`)) return null;

    const match = imageUrl.match(/\/upload\/(?:v\d+\/)?(.+?)\.[a-z0-9]+(?:\?.*)?$/i);
    if (!match?.[1]) return null;
    return match[1];
}

/**
 * Elimina un asset en Cloudinary si las credenciales están configuradas.
 */
export async function deleteCloudinaryAssetIfPossible(publicId: string): Promise<void> {
    const cfg = getCloudinaryConfig();
    if (!cfg || !publicId) return;

    cloudinary.config({
        cloud_name: cfg.cloudName,
        api_key: cfg.apiKey,
        api_secret: cfg.apiSecret,
    });

    await cloudinary.uploader.destroy(publicId, { resource_type: 'image', invalidate: true });
}

/**
 * Limpia de forma no bloqueante una imagen anterior en Cloudinary cuando fue reemplazada o quitada.
 */
export function cleanupReplacedCloudinaryImage(
    oldImageUrl: string | null | undefined,
    oldImagePublicId: string | null | undefined,
    newImageUrl: string | null | undefined,
    newImagePublicId: string | null | undefined
): void {
    if (!oldImageUrl || oldImageUrl === (newImageUrl || null)) return;

    const cfg = getCloudinaryConfig();
    if (!cfg || !oldImageUrl.includes(`res.cloudinary.com/${cfg.cloudName}/`)) return;

    const publicIdToDelete = oldImagePublicId || extractCloudinaryPublicIdFromUrl(oldImageUrl, cfg.cloudName);
    if (publicIdToDelete && publicIdToDelete !== (newImagePublicId || null)) {
        deleteCloudinaryAssetIfPossible(publicIdToDelete)
            .catch((e) => console.error('Cloudinary delete failed:', e));
    }
}

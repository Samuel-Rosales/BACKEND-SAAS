import jwt from 'jsonwebtoken';

const envSecret = process.env.JWT_SECRET?.trim();
if (!envSecret && process.env.NODE_ENV === 'production') {
  throw new Error('[SECURITY] JWT_SECRET es obligatorio en producción.');
}
const SECRET: string = envSecret || 'secret_default_dev';
const EXPIRES: string = process.env.JWT_EXPIRES_IN || '30d';

export const generateToken = (payload: object): string => {
  return jwt.sign(payload, SECRET, { expiresIn: EXPIRES } as jwt.SignOptions);
};

export const verifyToken = (token: string): jwt.JwtPayload | null => {
  try {
    const decoded = jwt.verify(token, SECRET);
    return typeof decoded === 'object' && decoded !== null ? decoded : null;
  } catch (error) {
    return null;
  }
};

import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import https from 'node:https';
import { v4 as uuidv4 } from 'uuid';

let s3Client = null;
let warnedTlsInsecure = false;

/** Read Spaces config at call time so dotenv can load before first upload. */
function getSpacesConfig() {
  return {
    spacesEndpoint: process.env.DO_SPACES_ENDPOINT,
    spacesKey: process.env.DO_SPACES_KEY,
    spacesSecret: process.env.DO_SPACES_SECRET,
    spacesName: process.env.DO_SPACES_NAME,
    spacesRegion: process.env.DO_SPACES_REGION || 'nyc3',
    spacesTlsInsecure:
      process.env.DO_SPACES_TLS_REJECT_UNAUTHORIZED === '0' ||
      process.env.DO_SPACES_TLS_REJECT_UNAUTHORIZED === 'false',
  };
}

function getS3Client() {
  if (s3Client) return s3Client;

  const {
    spacesEndpoint,
    spacesKey,
    spacesSecret,
    spacesRegion,
    spacesTlsInsecure,
  } = getSpacesConfig();

  if (!spacesEndpoint || !spacesKey || !spacesSecret) {
    throw new Error('DigitalOcean Spaces credentials not configured');
  }

  if (spacesTlsInsecure && !warnedTlsInsecure) {
    warnedTlsInsecure = true;
    console.warn(
      '[Spaces] DO_SPACES_TLS_REJECT_UNAUTHORIZED=false: TLS verification disabled for Spaces (S3) requests only. ' +
        'Add your proxy CA via NODE_EXTRA_CA_CERTS when possible.'
    );
  }

  const s3ClientConfig = {
    endpoint: `https://${spacesEndpoint}`,
    region: spacesRegion,
    credentials: {
      accessKeyId: spacesKey,
      secretAccessKey: spacesSecret,
    },
    forcePathStyle: false,
  };

  if (spacesTlsInsecure) {
    s3ClientConfig.requestHandler = new NodeHttpHandler({
      httpsAgent: new https.Agent({ rejectUnauthorized: false }),
    });
  }

  s3Client = new S3Client(s3ClientConfig);
  return s3Client;
}

/**
 * Upload a file to DigitalOcean Spaces
 * @param {Buffer} fileBuffer - File buffer
 * @param {string} mimetype - File MIME type
 * @param {string} folder - Folder path in the space (e.g., 'profiles', 'stories')
 * @param {string} originalName - Original filename (for extension)
 * @returns {Promise<string>} Public URL of the uploaded file
 */
export const uploadToSpaces = async (fileBuffer, mimetype, folder = 'profiles', originalName = '') => {
  try {
    const { spacesEndpoint, spacesKey, spacesSecret, spacesName } = getSpacesConfig();
    if (!spacesEndpoint || !spacesKey || !spacesSecret || !spacesName) {
      throw new Error('DigitalOcean Spaces credentials not configured');
    }

    const ext = originalName.split('.').pop() || 'jpg';
    const filename = `${folder}/${uuidv4()}.${ext}`;

    const command = new PutObjectCommand({
      Bucket: spacesName,
      Key: filename,
      Body: fileBuffer,
      ContentType: mimetype,
      ACL: 'public-read',
    });

    await getS3Client().send(command);

    return `https://${spacesName}.${spacesEndpoint}/${filename}`;
  } catch (error) {
    console.error('Upload to Spaces error:', error);
    throw new Error(`Failed to upload to DigitalOcean Spaces: ${error.message}`);
  }
};

/**
 * Delete a file from DigitalOcean Spaces
 * @param {string} fileUrl - Full URL of the file to delete
 * @returns {Promise<void>}
 */
export const deleteFromSpaces = async (fileUrl) => {
  try {
    const { spacesEndpoint, spacesKey, spacesSecret, spacesName } = getSpacesConfig();
    if (!spacesEndpoint || !spacesKey || !spacesSecret || !spacesName) {
      throw new Error('DigitalOcean Spaces credentials not configured');
    }

    const urlParts = fileUrl.split(`${spacesName}.${spacesEndpoint}/`);
    if (urlParts.length < 2) {
      throw new Error('Invalid file URL');
    }

    const key = urlParts[1];
    const command = new DeleteObjectCommand({
      Bucket: spacesName,
      Key: key,
    });

    await getS3Client().send(command);
  } catch (error) {
    console.error('Delete from Spaces error:', error);
    throw new Error(`Failed to delete from DigitalOcean Spaces: ${error.message}`);
  }
};

/**
 * Upload middleware for multer - converts file to buffer and uploads to Spaces
 * @param {string} folder - Folder path in the space
 * @returns {Function} Express middleware
 */
export const spacesUploadMiddleware = (folder = 'profiles') => {
  return async (req, res, next) => {
    if (!req.file) {
      return next();
    }

    try {
      const publicUrl = await uploadToSpaces(
        req.file.buffer,
        req.file.mimetype,
        folder,
        req.file.originalname
      );

      req.file.location = publicUrl;
      next();
    } catch (error) {
      console.error('Spaces upload middleware error:', error);
      return res.status(500).json({
        message: 'Failed to upload file to DigitalOcean Spaces',
        error: error.message,
      });
    }
  };
};

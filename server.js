const express = require('express');
const cors = require('cors');
const axios = require('axios');
const cloudinary = require('cloudinary').v2;
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json());

// Configure Cloudinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Image Migration Backend is running',
    cloudinaryConfigured: !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY)
  });
});

// Upload image from URL endpoint
app.post('/api/admin/media/upload-from-url', async (req, res) => {
  try {
    const { url } = req.body;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Image URL is required'
      });
    }

    console.log(`[${new Date().toISOString()}] Downloading image from: ${url}`);

    // Download image from URL
    const imageResponse = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 30000, // 30 second timeout
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; ImageMigrationBot/1.0)',
        'Accept': 'image/*',
      },
      maxRedirects: 5,
    });

    console.log(`[${new Date().toISOString()}] Image downloaded successfully. Size: ${imageResponse.data.length} bytes`);

    // Convert to base64 for Cloudinary
    const base64Image = Buffer.from(imageResponse.data).toString('base64');
    const contentType = imageResponse.headers['content-type'] || 'image/jpeg';
    const dataURI = `data:${contentType};base64,${base64Image}`;

    console.log(`[${new Date().toISOString()}] Uploading to Cloudinary...`);

    // Upload to Cloudinary
    const uploadResult = await cloudinary.uploader.upload(dataURI, {
      folder: process.env.CLOUDINARY_FOLDER || 'products',
      resource_type: 'image',
      timeout: 60000, // 60 second timeout for upload
    });

    console.log(`[${new Date().toISOString()}] Upload successful: ${uploadResult.secure_url}`);

    return res.json({
      success: true,
      data: {
        url: uploadResult.secure_url,
        publicId: uploadResult.public_id,
        secure_url: uploadResult.secure_url,
        originalUrl: url,
        width: uploadResult.width,
        height: uploadResult.height,
        format: uploadResult.format,
        bytes: uploadResult.bytes,
      }
    });

  } catch (error) {
    console.error(`[${new Date().toISOString()}] Upload from URL error:`, error.message);

    // More detailed error messages
    let errorMessage = 'Failed to upload image from URL';

    if (error.response) {
      // HTTP error from source URL
      errorMessage = `Failed to download image: HTTP ${error.response.status}`;
    } else if (error.code === 'ECONNABORTED') {
      errorMessage = 'Request timeout - image took too long to download';
    } else if (error.code === 'ENOTFOUND') {
      errorMessage = 'Could not resolve domain - check URL';
    } else if (error.message.includes('cloudinary')) {
      errorMessage = `Cloudinary error: ${error.message}`;
    }

    return res.status(500).json({
      success: false,
      message: errorMessage,
      details: error.message,
    });
  }
});

// Batch upload endpoint (bonus - faster for multiple images)
app.post('/api/admin/media/bulk-upload-from-urls', async (req, res) => {
  try {
    const { urls } = req.body;

    if (!urls || !Array.isArray(urls)) {
      return res.status(400).json({
        success: false,
        message: 'URLs array is required'
      });
    }

    console.log(`[${new Date().toISOString()}] Starting bulk upload of ${urls.length} images`);

    const results = [];
    let successful = 0;
    let failed = 0;

    for (const url of urls) {
      try {
        // Download image
        const imageResponse = await axios.get(url, {
          responseType: 'arraybuffer',
          timeout: 30000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; ImageMigrationBot/1.0)',
          },
        });

        // Convert to base64
        const base64Image = Buffer.from(imageResponse.data).toString('base64');
        const contentType = imageResponse.headers['content-type'] || 'image/jpeg';
        const dataURI = `data:${contentType};base64,${base64Image}`;

        // Upload to Cloudinary
        const uploadResult = await cloudinary.uploader.upload(dataURI, {
          folder: process.env.CLOUDINARY_FOLDER || 'products',
          resource_type: 'image',
        });

        results.push({
          originalUrl: url,
          newUrl: uploadResult.secure_url,
          success: true,
        });
        successful++;

      } catch (error) {
        results.push({
          originalUrl: url,
          success: false,
          error: error.message,
        });
        failed++;
      }
    }

    console.log(`[${new Date().toISOString()}] Bulk upload completed. Success: ${successful}, Failed: ${failed}`);

    return res.json({
      success: true,
      results,
      summary: {
        total: urls.length,
        successful,
        failed,
      }
    });

  } catch (error) {
    console.error('Bulk upload error:', error);
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

// List images from Cloudinary folder
app.get('/api/admin/media/list', async (req, res) => {
  try {
    const { limit = 50, next_cursor } = req.query;
    const folder = process.env.CLOUDINARY_FOLDER || 'products';

    console.log(`[${new Date().toISOString()}] Listing images from folder: ${folder}`);

    const options = {
      type: 'upload',
      prefix: folder,
      max_results: parseInt(limit),
      resource_type: 'image',
    };

    // Add next_cursor if provided for pagination
    if (next_cursor) {
      options.next_cursor = next_cursor;
    }

    const result = await cloudinary.api.resources(options);

    console.log(`[${new Date().toISOString()}] Found ${result.resources.length} images`);

    // Transform to match our frontend format
    const images = result.resources.map(resource => ({
      publicId: resource.public_id,
      url: resource.secure_url,
      name: resource.public_id.split('/').pop() || 'Image',
      format: resource.format,
      width: resource.width,
      height: resource.height,
      bytes: resource.bytes,
      createdAt: resource.created_at,
    }));

    return res.json({
      success: true,
      data: {
        images,
        next_cursor: result.next_cursor,
        total: result.total_count,
      }
    });

  } catch (error) {
    console.error(`[${new Date().toISOString()}] List images error:`, error.message);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to list images from Cloudinary'
    });
  }
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Server error:', err);
  res.status(500).json({
    success: false,
    message: 'Internal server error',
    error: err.message,
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`\n========================================`);
  console.log(`Image Migration Backend Server`);
  console.log(`========================================`);
  console.log(`Server running on: http://localhost:${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/health`);
  console.log(`\nCloudinary Configuration:`);
  console.log(`  Cloud Name: ${process.env.CLOUDINARY_CLOUD_NAME || 'NOT SET'}`);
  console.log(`  API Key: ${process.env.CLOUDINARY_API_KEY ? '***' + process.env.CLOUDINARY_API_KEY.slice(-4) : 'NOT SET'}`);
  console.log(`  Folder: ${process.env.CLOUDINARY_FOLDER || 'products'}`);
  console.log(`========================================\n`);
});

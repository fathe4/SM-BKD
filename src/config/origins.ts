/** Sites allowed to call the API from a browser. Add more with CORS_ORIGINS="https://a.com,https://b.com". */
export const corsOrigins = [
  ...new Set(
    [
      process.env.FRONTEND_URL,
      process.env.CLIENT_URL,
      ...(process.env.CORS_ORIGINS || "").split(","),
      "https://dambala.ca",
      "https://www.dambala.ca",
      "https://admin.dambala.ca",
      ...(process.env.NODE_ENV === "production" ? [] : ["http://localhost:3000", "http://localhost:4200", "http://localhost:8081"]),
    ]
      .map((o) => (o || "").trim().replace(/\/$/, ""))
      .filter(Boolean),
  ),
];

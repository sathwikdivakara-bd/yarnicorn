import apiHandler from "../netlify/functions/api.mjs";

export default {
  fetch(request) {
    return apiHandler(request);
  },
};

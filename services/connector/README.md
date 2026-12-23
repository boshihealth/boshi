# services/connector

The connector service: runs the installed connector plugins, one per data source (Epic first, via SMART on FHIR standalone patient launch). It provides what every plugin needs: the SMART redirect endpoint, encrypted token storage, scheduled sync, retries, and writing to Medplum. Client IDs and secrets come from the environment, never from this repo.

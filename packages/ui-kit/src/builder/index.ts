// The dashboard builder: the grid you edit on, the inspector, Add widget and their helpers. Data
// comes in as props, and a server's tools and the prompt field through the kit's host
// (KitHostProvider), so any app can run it.
export * from './types';
export * from './editing';
export * from './servers';
export * from './AddWidget';
export * from './EditGrid';
export * from './Inspector';
export * from './SchemaForm';
export * from './ServerSelect';
export { default as dashboardStyles } from './Dashboards.module.css';

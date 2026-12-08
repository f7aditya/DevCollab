import { TaskRepository } from "../repositories/task.repository";
import { ProjectRoleRepository } from "../../projects/repositories/projectRole.repository";
import { CreateTaskInput, UpdateTaskInput } from "../dtos/task.schema";
import { AppError } from "../../../core/errors/AppError";
import { ITask } from "../models/Task";

export const TaskService = {
  async getTasksForProject(projectId: string): Promise<ITask[]> {
    return TaskRepository.findByProject(projectId);
  },

  async getTaskById(taskId: string, projectId: string): Promise<ITask> {
    const task = await TaskRepository.findById(taskId);
    if (!task) {
      throw new AppError("Task not found", 404);
    }
    // Security check: ensure task belongs to the project in the URL
    if (task.projectId.toString() !== projectId) {
      throw new AppError("Task does not belong to this project", 400);
    }
    return task;
  },

  async createTask(
    projectId: string,
    reporterId: string,
    data: CreateTaskInput,
  ): Promise<ITask> {
    // If an assignee is provided, ensure they are a member of the project
    if (data.assigneeId) {
      const isMember = await ProjectRoleRepository.findRole(
        projectId,
        data.assigneeId,
      );
      if (!isMember) {
        throw new AppError("Assignee is not a member of this project", 400);
      }
    }

    return TaskRepository.create(projectId, reporterId, data);
  },

  async updateTask(
    taskId: string,
    projectId: string,
    data: UpdateTaskInput,
  ): Promise<{ task: ITask; moved: boolean }> {
    // Verify task exists and belongs to project
    const existingTask = await this.getTaskById(taskId, projectId);

    if (data.assigneeId) {
      const isMember = await ProjectRoleRepository.findRole(
        projectId,
        data.assigneeId,
      );
      if (!isMember) {
        throw new AppError("Assignee is not a member of this project", 400);
      }
    }

    const updatedTask = await TaskRepository.updateByIdForProject(
      taskId,
      projectId,
      data,
    );
    if (!updatedTask) {
      throw new AppError("Task could not be updated", 500);
    }
    return {
      task: updatedTask,
      moved: existingTask.status !== updatedTask.status,
    };
  },

  async deleteTask(taskId: string, projectId: string): Promise<ITask> {
    await this.getTaskById(taskId, projectId);
    const deletedTask = await TaskRepository.deleteByIdForProject(
      taskId,
      projectId,
    );
    if (!deletedTask) {
      throw new AppError("Task could not be deleted", 500);
    }
    return deletedTask;
  },

  async reorderTasks(
    projectId: string,
    tasks: { id: string; status: string; order: number }[],
  ): Promise<ITask[]> {
    const taskIds = tasks.map((task) => task.id);
    if (new Set(taskIds).size !== taskIds.length) {
      throw new AppError(
        "Duplicate task IDs are not allowed in a reorder request",
        400,
      );
    }

    await Promise.all(
      tasks.map((task) => this.getTaskById(task.id, projectId)),
    );

    const updatedTasks = await Promise.all(
      tasks.map((task) =>
        TaskRepository.updateByIdForProject(task.id, projectId, {
          status: task.status as any,
          order: task.order,
        } as any),
      ),
    );
    if (updatedTasks.some((task) => !task)) {
      throw new AppError("One or more tasks could not be reordered", 500);
    }

    return updatedTasks as ITask[];
  },
};
